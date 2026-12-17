"""overlay: share RAM between SDCC pic14 compiler temporaries (a "compiled stack", like the vendor's).

SDCC gives every compiler-assigned register (r0xNNNN) of every function its own permanent byte.
Working on the whole program's assembly (all modules), this tool:

 1. splits each module into code blocks (one per `code` section = one SDCC pBlock/function);
 2. intra-block: computes liveness of each r0x register over the block's control-flow graph and
    colours the interference graph, so registers never live at the same time share a slot;
 3. inter-block: builds the call graph and gives each block a frame offset
        offset(f) = max(offset(caller) + size(caller))   over all callers
    so frames of functions that can be active together never overlap. Interrupt-reachable blocks
    get a separate region after the main tree;
 4. rewrites every use of an overlaid register to (__fmd_ovl + k), deletes its `res` line, and
    writes a module defining __fmd_ovl.

Safety fallbacks (the register keeps its own private byte, exactly as SDCC allocated it):
  * a block containing a computed jump (write to PCL) or '$'-relative operands: no intra-block sharing;
  * a register whose address is taken (e.g. MOVLW r0x.., low/high r0x..) or that is live on block
    entry: never shared;
  * any function-pointer use (a function label used as data): no inter-block sharing at all;
  * a block reachable from both main and the interrupt: its registers are not overlaid.

usage: python overlay.py out_ovl.asm module1.asm [module2.asm ...] [--stats]
"""
import re, sys
from collections import defaultdict

REG_RE = re.compile(r'\br0x[0-9A-Fa-f]+\b')
SKIPS = {'BTFSC', 'BTFSS', 'DECFSZ', 'INCFSZ'}
NOFALL = {'GOTO', 'RETURN', 'RETLW', 'RETFIE'}
# ops whose file operand is only written (not read)
DEF_ONLY = {'MOVWF', 'CLRF'}
FD_OPS = {'ADDWF', 'ANDWF', 'IORWF', 'XORWF', 'SUBWF', 'MOVF', 'COMF', 'INCF', 'DECF',
          'RLF', 'RRF', 'SWAPF', 'INCFSZ', 'DECFSZ'}
BIT_RMW = {'BCF', 'BSF'}
BIT_TEST = {'BTFSC', 'BTFSS'}


class Instr:
    __slots__ = ('line', 'op', 'args', 'idx')

    def __init__(self, line, op, args, idx):
        self.line, self.op, self.args, self.idx = line, op, args, idx


def parse_module(path):
    lines = open(path).read().split('\n')
    blocks = []                    # each: dict(start, end, instrs, labels{name: instr_pos}, name)
    cur = None
    decl = {}                      # reg -> (line index, size)
    in_udl = False
    for i, text in enumerate(lines):
        body = text.split(';', 1)[0].rstrip()
        m = re.match(r'^(\S+)\s+(code|udata|udata_ovr|udata_shr|idata)\b', body)
        if m:
            in_udl = m.group(2) == 'udata'
            if m.group(2) == 'code':
                cur = {'start': i, 'instrs': [], 'labels': {}, 'names': []}
                blocks.append(cur)
            else:
                cur = None
            continue
        if in_udl:
            m = re.match(r'^(r0x[0-9A-Fa-f]+)\s+res\s+(\d+)', body)
            if m:
                decl[m.group(1)] = (i, int(m.group(2)))
                continue
        if cur is None or not body.strip():
            continue
        if not body[0].isspace():
            m = re.match(r'^([\w.$?@]+):?\s*(.*)$', body)
            if m:
                cur['labels'][m.group(1)] = len(cur['instrs'])
                if not re.match(r'^_\d+_DS_$', m.group(1)) and m.group(1).startswith('_'):
                    cur['names'].append(m.group(1))
                body = '\t' + m.group(2) if m.group(2) else ''
            if not body.strip():
                continue
        toks = body.strip().split(None, 1)
        op = toks[0].upper()
        args = toks[1].strip() if len(toks) > 1 else ''
        cur['instrs'].append(Instr(i, op, args, len(cur['instrs'])))
    return lines, blocks, decl


def uses_defs(ins):
    regs = REG_RE.findall(ins.args)
    if not regs or ins.op in ('BANKSEL', 'PAGESEL', 'BANKISEL'):
        return set(), set()
    r = regs[0]
    a = ins.args.replace(' ', '').upper()
    if ins.op in DEF_ONLY:
        return set(), {r}
    if ins.op in FD_OPS:
        d = a.endswith(',F') or a.endswith(',1')
        return {r}, ({r} if d else set())
    if ins.op in BIT_RMW:
        return {r}, {r}
    if ins.op in BIT_TEST:
        return {r}, set()
    return {r}, {r}                 # anything unexpected: treat as read+write


Z_WRITERS = {'ADDWF', 'ANDWF', 'IORWF', 'XORWF', 'SUBWF', 'MOVF', 'COMF', 'INCF', 'DECF', 'CLRF', 'CLRW',
             'ADDLW', 'ANDLW', 'IORLW', 'XORLW', 'SUBLW'}
C_WRITERS = {'ADDWF', 'SUBWF', 'ADDLW', 'SUBLW', 'RLF', 'RRF'}


def flags_ud(x):
    """uses/defs of the C and Z flags (pseudo-registers 'C', 'Z')."""
    a = x.args.replace(' ', '').upper()
    u, d = set(), set()
    st = re.match(r'^(STATUS|_STATUS|0X03|3)(,|$)', a)
    if x.op in ('BTFSC', 'BTFSS') and st:
        bit = a.split(',')[1] if ',' in a else ''
        u |= {'C'} if bit == '0' else {'Z'} if bit == '2' else set()
        return u, d
    if x.op in ('BCF', 'BSF') and st:
        bit = a.split(',')[1] if ',' in a else ''
        return set(), ({'C'} if bit == '0' else {'Z'} if bit == '2' else set())
    if st:                                          # any other direct STATUS access: be conservative
        return {'C', 'Z'}, {'C', 'Z'}
    if x.op in ('RLF', 'RRF'):
        u.add('C')
    if x.op in Z_WRITERS:
        d.add('Z')
    if x.op in C_WRITERS:
        d.add('C')
    if x.op == 'CALL':
        d |= {'C', 'Z'}
    return u, d


def analyze(blk):
    """successors and liveness (temps + flags) for a block."""
    ins = blk['instrs']
    n = len(ins)
    succ = [[] for _ in range(n)]
    exit_live = [False] * n
    for k, x in enumerate(ins):
        if x.op not in NOFALL:
            if k + 1 < n:
                succ[k].append(k + 1)
            else:
                exit_live[k] = True
        if x.op in SKIPS:
            if k + 2 < n:
                succ[k].append(k + 2)
            else:
                exit_live[k] = True
        if x.op == 'GOTO':
            t = blk['labels'].get(x.args.split()[0] if x.args else '')
            if t is not None and t < n:
                succ[k].append(t)
            else:
                exit_live[k] = True
    ud = []
    for x in ins:
        u1, d1 = uses_defs(x)
        u2, d2 = flags_ud(x)
        ud.append((u1 | u2, d1 | d2))
    live_in = [set() for _ in range(n)]
    live_out = [set() for _ in range(n)]
    changed = True
    while changed:
        changed = False
        for k in range(n - 1, -1, -1):
            out = {'C', 'Z'} if exit_live[k] else set()
            for s_ in succ[k]:
                out |= live_in[s_]
            u, d = ud[k]
            inn = u | (out - d)
            if out != live_out[k] or inn != live_in[k]:
                live_out[k], live_in[k] = out, inn
                changed = True
    return succ, ud, live_in, live_out


def is_unsafe(ins):
    return any(x.op in ('MOVWF', 'ADDWF', 'SUBWF', 'IORWF', 'XORWF', 'ANDWF', 'CLRF', 'INCF', 'DECF', 'BSF', 'BCF')
               and re.match(r'^(PCL|_PCL|0x02|2)\b', x.args) for x in ins) or \
           any('$' in x.args for x in ins if x.op not in ('PAGESEL', 'BANKSEL'))


def cleanup_block(blk, decl, excluded):
    """Delete dead stores to temporaries and reloads of a temporary just stored from W.
    Returns the source line indices removed."""
    removed = []
    if is_unsafe(blk['instrs']):
        return removed
    while True:
        ins = blk['instrs']
        succ, ud, live_in, live_out = analyze(blk)
        targets = set(blk['labels'].values())
        kill = None
        for k, x in enumerate(ins):
            prev_skip = k > 0 and ins[k - 1].op in SKIPS
            regs = REG_RE.findall(x.args)
            r = regs[0] if regs else None
            if r is None or r not in decl or r in excluded or decl[r][1] != 1 or prev_skip:
                continue
            if x.op == 'MOVWF' and r not in live_out[k]:
                kill = k; break
            if x.op == 'CLRF' and r not in live_out[k] and 'Z' not in live_out[k]:
                kill = k; break
            if (x.op == 'MOVF' and x.args.replace(' ', '').upper().endswith(',W') and k > 0 and k not in targets
                    and ins[k - 1].op == 'MOVWF' and REG_RE.findall(ins[k - 1].args)[:1] == [r]
                    and not (k > 1 and ins[k - 2].op in SKIPS) and 'Z' not in live_out[k]):
                kill = k; break
        if kill is None:
            return removed
        removed.append(ins[kill].line)
        del ins[kill]
        for lab, pos in blk['labels'].items():
            if pos > kill:
                blk['labels'][lab] = pos - 1


def find_copies(blk, decl):
    """(k, src, dst): instruction k is MOVWF dst and W provably holds temp src (MOVF src,W before)."""
    ins = blk['instrs']
    targets = set(blk['labels'].values())
    out = []
    for k, x in enumerate(ins):
        if x.op != 'MOVWF' or k in targets:
            continue
        dst = REG_RE.findall(x.args)
        if not dst or dst[0] not in decl:
            continue
        j = k - 1
        while j >= 0 and ins[j].op == 'MOVWF' and j not in targets:
            j -= 1
        if j < 0 or j + 1 in targets and j + 1 != k + 1 and j + 1 <= k and j + 1 != k and False:
            continue
        if any(t in targets for t in range(j + 1, k + 1)):
            continue
        y = ins[j]
        src = REG_RE.findall(y.args)
        if (y.op == 'MOVF' and y.args.replace(' ', '').upper().endswith(',W') and src and src[0] in decl
                and not (j > 0 and ins[j - 1].op in SKIPS)):
            out.append((k, src[0], dst[0]))
    return out


def color_block(blk, decl, fixed):
    """Return (slot_of_reg, frame_size, removed_lines) for one block.
    fixed: regs that keep SDCC's own byte. Copies between temps are coalesced where possible."""
    ins = blk['instrs']
    regs = sorted({r for x in ins for r in REG_RE.findall(x.args) if r in decl})
    if not regs:
        return {}, 0, []
    unsafe = is_unsafe(ins)
    n = len(ins)
    succ, ud, live_in, live_out = analyze(blk)
    ud = [(u - {'C', 'Z'}, d - {'C', 'Z'}) for u, d in ud]
    live_out = [o - {'C', 'Z'} for o in live_out]
    excluded = set(fixed) | ((live_in[0] - {'C', 'Z'}) if n else set())   # address taken / read before written
    regs = [r for r in regs if r not in excluded]
    private = {r for r in regs if decl[r][1] != 1}
    if unsafe:
        private |= set(regs)
    copies = [] if unsafe else find_copies(blk, decl)
    copy_at = {k: src for k, src, dst in copies}
    partners = defaultdict(set)
    for k, a, b in copies:
        partners[a].add(b); partners[b].add(a)
    interf = defaultdict(set)
    for k in range(n):
        u, d = ud[k]
        for a in d:
            for b in live_out[k]:
                if a != b and copy_at.get(k) != b:
                    interf[a].add(b); interf[b].add(a)
    slot, size = {}, 0
    for r in [r for r in regs if r in private]:
        slot[r] = size; size += decl[r][1]
    base = size
    for r in sorted([r for r in regs if r not in private], key=lambda r: -len(interf[r])):
        taken = {slot[o] for o in interf[r] if o in slot}
        pref = [slot[p] for p in partners[r] if p in slot and slot[p] >= base and slot[p] not in taken]
        if pref:
            c = pref[0]
        else:
            c = base
            while c in taken:
                c += 1
        slot[r] = c
        size = max(size, c + 1)
    # copies that became self-moves: drop the MOVWF (W and flags are unchanged by it)
    removed = []
    for k, a, b in copies:
        if a in slot and b in slot and slot[a] == slot[b] and a not in private and b not in private:
            removed.append(ins[k].line)
    return slot, size, removed


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    if '--rt' in sys.argv:
        args.remove(sys.argv[sys.argv.index('--rt') + 1])
    stats = '--stats' in sys.argv
    out_path, mods = args[0], args[1:]
    parsed = {m: parse_module(m) for m in mods}

    # address-taken registers and function-pointer use
    func_owner = {}                 # function label -> (module, block index)
    for m, (lines, blocks, decl) in parsed.items():
        for bi, b in enumerate(blocks):
            if b['instrs'] and all(x.op == 'RETLW' for x in b['instrs']):
                continue            # const data table (RETLW list), not code: its address is not a function pointer
            for nm in b['names']:
                func_owner[nm] = (m, bi)
    fptr = False
    addr_taken = defaultdict(set)
    for m, (lines, blocks, decl) in parsed.items():
        for b in blocks:
            for x in b['instrs']:
                if x.op in ('MOVLW', 'RETLW', 'ADDLW', 'IORLW', 'XORLW', 'ANDLW', 'SUBLW'):
                    for r in REG_RE.findall(x.args):
                        addr_taken[m].add(r)
                    if any(t in func_owner for t in re.findall(r'[\w.?@]+', x.args)):
                        fptr = True
        for text in lines:
            if re.search(r'\b(low|high|upper)\s*\(?\s*r0x', text, re.I):
                addr_taken[m] |= set(REG_RE.findall(text))

    # registers referenced from more than one block of a module are left alone
    multi_of = {}
    for m, (lines, blocks, decl) in parsed.items():
        seen = defaultdict(set)
        for bi, b in enumerate(blocks):
            for x in b['instrs']:
                for r in REG_RE.findall(x.args):
                    seen[r].add(bi)
        multi_of[m] = {r for r, s_ in seen.items() if len(s_) > 1}

    # dead-store / redundant-reload cleanup, then colour each block
    removed_lines = defaultdict(set)
    frames = {}                     # (m, bi) -> (slot map, size)
    for m, (lines, blocks, decl) in parsed.items():
        for bi, b in enumerate(blocks):
            if '--no-cleanup' not in sys.argv:
                removed_lines[m] |= set(cleanup_block(b, decl, addr_taken[m] | multi_of[m]))
            slot, size, rem = color_block(b, decl, addr_taken[m] | multi_of[m])
            frames[(m, bi)] = (slot, size)
            removed_lines[m] |= set(rem)

    # registers referenced from more than one block of the module stay private (shared by SDCC)
    for m, (lines, blocks, decl) in parsed.items():
        seen = defaultdict(set)
        for bi, b in enumerate(blocks):
            for x in b['instrs']:
                for r in REG_RE.findall(x.args):
                    seen[r].add(bi)
        multi = {r for r, s in seen.items() if len(s) > 1}
        for bi in range(len(blocks)):
            slot, size = frames[(m, bi)]
            frames[(m, bi)] = ({r: s for r, s in slot.items() if r not in multi}, size)

    # call graph
    calls = defaultdict(set)
    for m, (lines, blocks, decl) in parsed.items():
        for bi, b in enumerate(blocks):
            for x in b['instrs']:
                if x.op == 'CALL':
                    t = x.args.split()[0]
                    if t in func_owner and func_owner[t] != (m, bi):
                        calls[(m, bi)].add(func_owner[t])
    roots_main = [func_owner[n] for n in ('_main',) if n in func_owner]
    roots_isr = []
    for m, (lines, blocks, decl) in parsed.items():
        for bi, b in enumerate(blocks):
            if re.search(r'\bcode\s+0x0*4\b', lines[b['start']]):
                roots_isr.append((m, bi))

    def reach(roots):
        seen, st = set(), list(roots)
        while st:
            f = st.pop()
            if f in seen:
                continue
            seen.add(f); st += list(calls[f])
        return seen
    rm, ri = reach(roots_main), reach(roots_isr)
    both = rm & ri

    # detect recursion (cycle) -> no inter-block sharing
    def has_cycle():
        color = {}
        def dfs(u):
            color[u] = 1
            for v in calls[u]:
                if color.get(v) == 1 or (color.get(v) is None and dfs(v)):
                    return True
            color[u] = 2
            return False
        return any(color.get(u) is None and dfs(u) for u in list(frames))
    share_frames = not fptr and not has_cycle()

    offset = {}

    def place(roots, start, region):
        # longest-path placement in the call DAG restricted to region
        order, seen = [], set()
        def topo(u):
            if u in seen:
                return
            seen.add(u)
            for v in calls[u]:
                if v in region:
                    topo(v)
            order.append(u)
        for r in roots:
            topo(r)
        order.reverse()
        top = start
        for u in order:
            offset.setdefault(u, start)
            for v in calls[u]:
                if v in region:
                    offset[v] = max(offset.get(v, start), offset[u] + frames[u][1])
        for u in order:
            top = max(top, offset[u] + frames[u][1])
        return top

    if share_frames:
        main_region = rm - both
        top = place(roots_main, 0, main_region)
        isr_region = ri - both
        top = place(roots_isr, top, isr_region)
    else:
        top = 0
    # blocks not placed (unreachable, shared main/isr, or no sharing): private consecutive frames
    for f in sorted(frames):
        if f not in offset or f in both:
            offset[f] = top
            top += frames[f][1]

    total = top
    before = 0
    # rewrite modules
    for m, (lines, blocks, decl) in parsed.items():
        rename = {}
        for bi, b in enumerate(blocks):
            slot, size = frames[(m, bi)]
            for r, s in slot.items():
                rename[r] = offset[(m, bi)] + s
        before += sum(sz for _, sz in decl.values())
        still_used = {r for b in blocks for x in b['instrs'] for r in REG_RE.findall(x.args)}
        dead = {decl[r][0] for r in rename} | removed_lines[m] | \
               {decl[r][0] for r in decl if r not in still_used and r not in addr_taken[m]}
        out = []
        for i, text in enumerate(lines):
            if i in dead:
                continue
            if rename and 'r0x' in text and not text.lstrip().startswith(';'):
                code, sep, cmt = text.partition(';')
                code = REG_RE.sub(lambda mm: f'(__fmd_ovl + {rename[mm.group(0)]})' if mm.group(0) in rename else mm.group(0), code)
                text = code + sep + cmt
            out.append(text)
        if rename:
            out.insert(next(i for i, t in enumerate(out) if t.strip() and not t.startswith(';')), '\textern\t__fmd_ovl')
        open(m, 'w', newline='\n').write('\n'.join(out))
    with open(out_path, 'w', newline='\n') as f:
        f.write('; generated by tools/overlay.py: shared frame area for compiler temporaries\n')
        f.write('\tradix\tdec\n\tglobal\t__fmd_ovl\n')
        if total:
            f.write(f'fmd_ovl\tudata\n__fmd_ovl\tres\t{total}\n')
        else:
            f.write('fmd_ovl\tudata\n__fmd_ovl\tres\t1\n')
        f.write('\tend\n')
    if stats:
        print(f'overlay: {before} temp bytes -> {total} overlay bytes'
              f'{" (frame sharing disabled: function pointers/recursion)" if not share_frames else ""}', file=sys.stderr)


STK_RE = re.compile(r'\b(STK\d\d|WSAVE|SSAVE|PSAVE)\b')
ALL_STK = {f'STK{i:02d}' for i in range(13)}
_S = lambda n: {f'STK{i:02d}' for i in range(n)}
# SDCC libsdcc routines (lib/src/pic14/libsdcc/regular/_gptr*.S, incl. macros.inc)
LIBSDCC_STK = {'__gptrget': _S(2), '__gptrget1': _S(2), '__codeptrget1': _S(2), '__gptrget2': _S(4),
               '__gptrget3': _S(5), '__gptrget4': _S(6), '__gptrput': _S(3), '__gptrput1': _S(3),
               '__gptrput2': _S(4), '__gptrput3': _S(5), '__gptrput4': _S(6)}


def rt_usage(rt_dir):
    """global symbol -> set of STK registers used by it (transitively), from sdk rt/*.asm sources."""
    import glob, os
    files = {}
    for f in glob.glob(os.path.join(rt_dir, '*.asm')):
        txt = open(f).read()
        code = [l.split(';', 1)[0] for l in txt.split('\n')]
        glob_syms = set()
        for l in code:
            m = re.match(r'\s+global\s+(.*)', l)
            if m:
                glob_syms |= {x.strip() for x in m.group(1).split(',')}
        body = [l for l in code if not re.match(r'\s+(extern|global)\b', l)]
        stk = set(STK_RE.findall('\n'.join(body)))
        deps = set(re.findall(r'\b(?:call|goto)\s+(_\w+)', '\n'.join(body), re.I))
        files[f] = (glob_syms, stk, deps)
    owner = {g: f for f, (gs, _, _) in files.items() for g in gs}

    def usage(sym, seen=None):
        seen = seen if seen is not None else set()
        f = owner.get(sym)
        if f is None or f in seen:
            return set()
        seen.add(f)
        gs, stk, deps = files[f]
        out = set(stk)
        for d in deps:
            out |= usage(d, seen)
        return out
    return {g: usage(g) for g in owner}


def trim_sharebank(mods, rt_dir, cinit):
    """Keep only the shared-bank registers the whole program uses (SDCC always reserves 16 bytes)."""
    rt = dict(LIBSDCC_STK)
    rt.update(rt_usage(rt_dir) if rt_dir else {})
    defined = set()
    texts = {m: open(m).read() for m in mods}
    for t in texts.values():
        defined |= set(re.findall(r'^(_\w+):', t, re.M))
    needed, isr = set(), False
    for t in texts.values():
        if re.search(r'^\S+\s+code\s+0x0*4\b', t, re.M):
            isr = True
        for l in t.split('\n'):
            body = l.split(';', 1)[0]
            if re.match(r'^\s*(global|extern)\b', body) or re.match(r'^(STK\d\d|[WSP]SAVE)\s+res', body):
                continue
            needed |= set(STK_RE.findall(body))
            m = re.match(r'\s+CALL\s+(_\w+)', body, re.I)
            if m and m.group(1) not in defined:
                needed |= rt.get(m.group(1), ALL_STK)       # unknown library routine: keep all
    if cinit:
        needed |= {f'STK{i:02d}' for i in range(6)}
    if isr:
        needed |= {'WSAVE', 'SSAVE', 'PSAVE'}
    for m, t in texts.items():
        out, in_sb = [], False
        for l in t.split('\n'):
            if re.match(r'^sharebank\s+udata_ovr', l):
                in_sb = True; out.append(l); continue
            if in_sb:
                mm = re.match(r'^(STK\d\d|[WSP]SAVE)\s+res', l)
                if mm:
                    if mm.group(1) in needed:
                        out.append(l)
                    continue
                in_sb = False
            mm = re.match(r'^\s+global\s+(STK\d\d|[WSP]SAVE)\s*$', l)
            if mm and mm.group(1) not in needed:
                continue
            out.append(l)
        open(m, 'w', newline='\n').write('\n'.join(out))
    return len(needed)


def isr_save_stk(mods, rt_dir, ovl_path):
    """SDCC's pic14 ISR prologue saves only W/STATUS/PCLATH/FSR. If the interrupt side (ISR + its callees,
    runtime helpers included) uses STK scratch registers that the main side also uses, an interrupt in the
    middle of e.g. a division corrupts it. Save/restore exactly those registers inside the ISR."""
    rt = dict(LIBSDCC_STK)
    rt.update(rt_usage(rt_dir) if rt_dir else {})
    parsed = {m: parse_module(m) for m in mods}
    owner, isr = {}, []
    for m, (lines, blocks, decl) in parsed.items():
        for bi, b in enumerate(blocks):
            if b['instrs'] and all(x.op == 'RETLW' for x in b['instrs']):
                continue
            for nm in b['names']:
                owner[nm] = (m, bi)
            if re.search(r'\bcode\s+0x0*4\b', lines[b['start']]):
                isr.append((m, bi))
    if not isr or '_main' not in owner:
        return 0

    def usage(roots):
        seen, todo, used = set(), list(roots), set()
        while todo:
            f = todo.pop()
            if f in seen:
                continue
            seen.add(f)
            m, bi = f
            for x in parsed[m][1][bi]['instrs']:
                used |= {r for r in STK_RE.findall(x.args) if r.startswith('STK')}
                if x.op == 'CALL':
                    t = x.args.split()[0]
                    if t in owner:
                        todo.append(owner[t])
                    else:
                        used |= rt.get(t, ALL_STK)
        return used
    shared = sorted(usage(isr) & usage([owner['_main']]))
    if not shared:
        return 0
    m, bi = isr[0]
    lines = parsed[m][0]
    save_at = next((i for i, l in enumerate(lines) if re.match(r'\s+MOVWF\s+___sdcc_saved_fsr\b', l)), None)
    rest_at = next((i for i, l in enumerate(lines) if re.match(r'\s+MOVF\s+___sdcc_saved_fsr\s*,\s*W', l)), None)
    if save_at is None or rest_at is None:
        print('overlay: ISR prologue/epilogue not recognised; STK registers NOT saved', file=sys.stderr)
        return 0
    if lines[rest_at - 1].strip().upper().startswith('BANKSEL'):
        rest_at -= 1
    saves = []
    for k, r in enumerate(shared):
        saves += [f'\tMOVF\t{r},W', f'\tMOVWF\t(__fmd_isr_save + {k})']
    restores = []
    for k, r in enumerate(shared):
        restores += [f'\tMOVF\t(__fmd_isr_save + {k}),W', f'\tMOVWF\t{r}']
    out = lines[:save_at + 1] + saves + lines[save_at + 1:rest_at] + restores + lines[rest_at:]
    first = next(i for i, t in enumerate(out) if t.strip() and not t.startswith(';'))
    out.insert(first, '\textern\t__fmd_isr_save')
    open(m, 'w', newline='\n').write('\n'.join(out))
    with open(ovl_path, 'a', newline='\n') as f:
        f.write(f'\tglobal\t__fmd_isr_save\nfmd_isrsave\tudata\n__fmd_isr_save\tres\t{len(shared)}\n')
    return len(shared)


def run_cli():
    """Everything `python overlay.py ...` does (tools/fmdpasses.py calls this in its own process)."""
    main()
    if True:
        _mods = [a for a in sys.argv[2:] if not a.startswith('--') and a.endswith('.asm')]
        _rt = sys.argv[sys.argv.index('--rt') + 1] if '--rt' in sys.argv else None
        _mods = [x for x in _mods if x != _rt]
        _ovl = sys.argv[1]
        # the overlay file ends with "end": drop it, append the save area, re-add it
        _txt = open(_ovl).read().rstrip()
        if _txt.endswith('end'):
            open(_ovl, 'w', newline='\n').write(_txt[:-3].rstrip() + '\n')
        _n = isr_save_stk(_mods, _rt, _ovl)
        with open(_ovl, 'a', newline='\n') as _f:
            _f.write('\tend\n')
        if _n and '--stats' in sys.argv:
            print(f'overlay: ISR saves {_n} shared STK registers', file=sys.stderr)
    if '--rt' in sys.argv:
        mods = [a for a in sys.argv[2:] if not a.startswith('--') and a.endswith('.asm')]
        rt_dir = sys.argv[sys.argv.index('--rt') + 1]
        mods = [m for m in mods if m != rt_dir]
        cinit = any(re.search(r'^\S+\s+idata\b', open(m).read(), re.M) for m in mods)
        n = trim_sharebank(mods, rt_dir, cinit)
        if '--stats' in sys.argv:
            print(f'sharebank: {n} of 16 shared bytes kept', file=sys.stderr)


if __name__ == '__main__':
    run_cli()
