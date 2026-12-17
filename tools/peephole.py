"""peephole: pattern rewrites on SDCC pic14 assembly.

1. Variable shifts with a signed count. SDCC emits a second, reversed loop for negative counts:
        MOVF  cnt,W              ; count in W
        BTFSC cnt,7              ; negative?   <- removed
        GOTO  Lneg               ;             <- removed
        SUBLW 0x00 ...  Lpos: ... (normal loop) ...
        GOTO  Lend               ;             <- removed  (only jump into it was the GOTO above)
    Lneg: ... reversed loop ...  ;             <- removed
    Lend:
   A negative (or >= 128) shift count is undefined behaviour in C, and the vendor compiler does
   not emit this path either. The rewrite only fires when the reversed block's labels are not
   referenced anywhere else.

2. IRP writes. SDCC sets STATUS.7 (IRP) before every indirect access (BCF STATUS,7 / BTFSC hi,0 /
   BSF STATUS,7). FT60F01X has no IRP: STATUS<7:6> are unimplemented and all RAM is below 0x100, so the
   three instructions do nothing and are removed.

3. Generic-pointer reads with a constant tag. SDCC passes the pointer as STK01 (low), STK00 (high) and the
   tag in W, then calls __gptrget1, which tests the tag at run time. When the tag is a literal:
     tag 0x00 (RAM):  MOVF lo,W / MOVWF FSR / MOVF INDF,W       (MOVF sym,W if lo is a constant address)
     tag 0x80 (code): MOVF hi,W / MOVWF PCLATH / MOVF lo,W / CALL __fmd_cjmp   (rt/cjmp.asm: MOVWF PCL;
                      the RETLW at the table entry returns here, as with __codeptrget1)
   This is what const-table indexing (`table[i]`) and `*&x` compile to.

4. Switch tables whose every case only loads a constant and jumps to the same place (`case 3: return 40;`):
   the table of GOTOs to `MOVLW k / GOTO end` blocks becomes a table of RETLW k, entered with
   CALL __fmd_cjmp followed by GOTO end. Saves two words per case. Costs one hardware-stack level while
   the table runs (the same as a const-table read).

5. `XORLW 0x00` right after an instruction that already set Z from the value in W (MOVF f,W, ANDLW, IORLW,
   XORLW, ANDWF/IORWF/XORWF f,W) is removed: W and Z are unchanged by it.

6. Guard (no rewrite): SDCC's pic14 port does not pass arguments through function pointers (SDCC 4.6:
   the call jumps through PCLATH/PCL but W/STK00.. are never loaded, so the callee gets garbage).
   A function whose address is taken and that has parameters is reported as an error.

usage: python peephole.py file.asm [...] [--stats]
"""
import re, sys


def instr(l):
    b = l.split(';', 1)[0].rstrip()
    if not b.strip() or not b[0].isspace():
        return None, None
    t = b.strip().split(None, 1)
    return t[0].upper(), (t[1].strip() if len(t) > 1 else '')


def label(l):
    m = re.match(r'^([\w.$?@]+):', l)
    return m.group(1) if m else None


def drop_negative_shift(lines):
    count = 0
    i = 0
    while i < len(lines) - 2:
        op1, a1 = instr(lines[i])
        op2, a2 = instr(lines[i + 1])
        m = re.match(r'^(.+),7$', a1.replace(' ', '')) if op1 == 'BTFSC' else None
        if not (m and op2 == 'GOTO'):
            i += 1
            continue
        lneg = a2.split()[0]
        # find "GOTO Lend" immediately followed by "Lneg:"
        j = next((k for k in range(i + 2, min(len(lines), i + 80)) if label(lines[k]) == lneg), None)
        if j is None:
            i += 1
            continue
        k = j - 1
        while k > i and instr(lines[k])[0] is None and label(lines[k]) is None:
            k -= 1
        opg, ag = instr(lines[k])
        if opg != 'GOTO':
            i += 1
            continue
        lend = ag.split()[0]
        e = next((q for q in range(j + 1, min(len(lines), j + 60)) if label(lines[q]) == lend), None)
        if e is None:
            i += 1
            continue
        # labels defined inside the removed block must only be referenced inside it (or by our GOTO)
        block = range(j, e)
        inner = {label(lines[q]) for q in block if label(lines[q])}
        ok = True
        for q, l in enumerate(lines):
            if q in block or q == i + 1:
                continue
            code = l.split(';', 1)[0]
            if any(re.search(r'\b' + re.escape(n) + r'\b', code) for n in inner if not code.startswith(n + ':')):
                ok = False
                break
        prev_op = instr(lines[i - 1])[0] if i > 0 else None
        if not ok or prev_op in ('BTFSC', 'BTFSS', 'DECFSZ', 'INCFSZ'):
            i += 1
            continue
        lines[j:e] = []
        del lines[k]
        del lines[i:i + 2]
        count += 1
    return count


SKIPS = ('BTFSC', 'BTFSS', 'DECFSZ', 'INCFSZ')
NOBANK = ('BANKSEL', 'PAGESEL')


def norm(a):
    return a.replace(' ', '').replace('\t', '').upper()


def prev_sig(lines, i, n, allow=NOBANK):
    """Indices of the n instructions before line i, skipping comments, blank lines and `allow` pseudo-ops.
    None if a label, a directive or the start of the file comes first."""
    out = []
    k = i - 1
    while k >= 0 and len(out) < n:
        if label(lines[k]):
            return None
        op, _ = instr(lines[k])
        if op is None:
            if lines[k].strip() and not lines[k].lstrip().startswith(';'):
                return None
        elif op not in allow:
            out.append(k)
        k -= 1
    return out[::-1] if len(out) == n else None


def after_skip(lines, i):
    """True if the instruction before line i is a skip (then i must not change size)."""
    p = prev_sig(lines, i, 1, allow=())
    return p is not None and instr(lines[p[0]])[0] in SKIPS


def drop_irp(lines):
    """Remove STATUS.7 (IRP) writes: BCF STATUS,7 and BTFSC x,0 / BSF STATUS,7."""
    dead = set()
    for i, l in enumerate(lines):
        op, a = instr(l)
        if op not in ('BCF', 'BSF') or norm(a) != 'STATUS,7':
            continue
        p = prev_sig(lines, i, 1, allow=('BANKSEL',))
        if p and instr(lines[p[0]])[0] in ('BTFSC', 'BTFSS'):
            if after_skip(lines, p[0]) or label_between(lines, p[0], i):
                continue
            dead.update((p[0], i))
        elif not after_skip(lines, i):
            dead.add(i)
    lines[:] = [l for k, l in enumerate(lines) if k not in dead]
    return len(dead)


def label_between(lines, a, b):
    return any(label(lines[k]) for k in range(a + 1, b))


def load_src(op, a):
    """('reg', name) for MOVF name,W; ('lit', expr) for MOVLW expr; else None."""
    if op == 'MOVF' and norm(a).endswith(',W'):
        return ('reg', a.rsplit(',', 1)[0].strip())
    if op == 'MOVLW':
        return ('lit', a.strip())
    return None


def lit_value(a):
    try:
        return int(a, 0)
    except ValueError:
        return None


def gptr_get1(lines):
    """__gptrget1 calls with a literal tag -> direct FSR/INDF or code-table read."""
    count = 0
    i = 0
    while i < len(lines):
        op, a = instr(lines[i])
        if not (op == 'CALL' and a.split()[0] == '__gptrget1'):
            i += 1
            continue
        idx = prev_sig(lines, i, 5)
        if idx is None or after_skip(lines, idx[0]):
            i += 1
            continue
        ins = [instr(lines[k]) for k in idx]
        lo, hi = load_src(*ins[0]), load_src(*ins[2])
        tag = lit_value(ins[4][1]) if ins[4][0] == 'MOVLW' else None
        if not (lo and hi and norm(ins[1][1]) == 'STK01' and ins[1][0] == 'MOVWF'
                and norm(ins[3][1]) == 'STK00' and ins[3][0] == 'MOVWF' and tag in (0x00, 0x80)):
            i += 1
            continue
        if tag == 0x00 and lo[0] == 'lit':
            new = ['\tMOVF\t%s,W' % lo[1]]
        elif tag == 0x00:
            new = ['\tMOVF\t%s,W' % lo[1], '\tMOVWF\tFSR', '\tMOVF\tINDF,W']
        else:
            ld = lambda s: ('\tMOVF\t%s,W' if s[0] == 'reg' else '\tMOVLW\t%s') % s[1]
            new = [ld(hi), '\tMOVWF\tPCLATH', ld(lo), '\tCALL\t__fmd_cjmp']
        # drop the five loads, the PAGESEL and the CALL; keep BANKSELs and comments
        dead = set(idx) | {i}
        dead |= {k for k in range(idx[0], i) if instr(lines[k])[0] == 'PAGESEL'}
        lines[idx[0]:i + 1] = new + [l for k, l in enumerate(lines[idx[0]:i + 1], idx[0]) if k not in dead]
        count += 1
        i = idx[0] + len(new)
    return count


def switch_retlw(lines):
    """GOTO table whose targets are all `MOVLW k / GOTO end` -> RETLW table entered by CALL."""
    count = 0
    labels = {label(l): k for k, l in enumerate(lines) if label(l)}
    text = '\n'.join(l.split(';', 1)[0] for l in lines)
    for i, l in enumerate(lines):
        op, a = instr(l)
        if op != 'MOVWF' or norm(a) != 'PCL':
            continue
        t = i + 1
        while t < len(lines) and instr(lines[t])[0] is None and not label(lines[t]) and not lines[t].strip():
            t += 1
        if t >= len(lines) or not label(lines[t]):
            continue
        ents = []
        k = t + 1
        while k < len(lines):
            o, x = instr(lines[k])
            if o == 'GOTO':
                ents.append(k)
            elif o is not None or label(lines[k]) or (lines[k].strip() and not lines[k].lstrip().startswith(';')):
                break
            k += 1
        if not ents:
            continue
        targets = [instr(lines[e])[1].split()[0] for e in ents]
        blocks, end, ok = {}, None, True
        for tg in set(targets):
            d = labels.get(tg)
            uses = len(re.findall(r'\b' + re.escape(tg) + r'\b', text)) - 1
            if d is None or uses != targets.count(tg):
                ok = False
                break
            q = [m for m in range(d + 1, min(len(lines), d + 8)) if instr(lines[m])[0] is not None or label(lines[m])][:2]
            if len(q) < 2 or any(label(lines[m]) for m in q):
                ok = False
                break
            (o1, a1), (o2, a2) = instr(lines[q[0]]), instr(lines[q[1]])
            if o1 != 'MOVLW' or o2 != 'GOTO' or (end is not None and a2.split()[0] != end):
                ok = False
                break
            end = a2.split()[0]
            # the block must not be reachable by falling through from above
            pk = d - 1
            while pk >= 0 and instr(lines[pk])[0] is None and not label(lines[pk]):
                pk -= 1
            po = instr(lines[pk])[0] if pk >= 0 else None
            if po not in ('GOTO', 'RETURN', 'RETLW', 'RETFIE') or after_skip(lines, pk):
                ok = False
                break
            blocks[tg] = (d, q[1], a1.strip())
        if not ok or end is None or after_skip(lines, i):
            continue
        for e, tg in zip(ents, targets):
            lines[e] = '\tRETLW\t%s' % blocks[tg][2]
        dead = set()
        for d, g, _ in blocks.values():
            dead.update(range(d, g + 1))
        lines[i] = '\tCALL\t__fmd_cjmp\n\tGOTO\t%s' % end
        lines[:] = [l for m, l in enumerate(lines) if m not in dead]
        lines[:] = '\n'.join(lines).split('\n')
        return count + 1 + switch_retlw(lines)
    return count


ZSETTERS = ('MOVF', 'ANDLW', 'IORLW', 'XORLW', 'ANDWF', 'IORWF', 'XORWF')


def drop_xorlw0(lines):
    dead = set()
    for i, l in enumerate(lines):
        op, a = instr(l)
        if op != 'XORLW' or lit_value(a) != 0:
            continue
        p = prev_sig(lines, i, 1, allow=())
        if not p:
            continue
        po, pa = instr(lines[p[0]])
        if po in ZSETTERS and (po.endswith('LW') or norm(pa).endswith(',W')) and p[0] not in dead:
            dead.add(i)
    lines[:] = [l for k, l in enumerate(lines) if k not in dead]
    return len(dead)


def add_extern(lines, name):
    if any(instr(l) == ('EXTERN', name) for l in lines):
        return
    k = next((k for k, l in enumerate(lines) if (instr(l)[0] or '') == 'EXTERN'), None)
    if k is None:
        k = next(k for k, l in enumerate(lines) if (instr(l)[0] or '') == 'INCLUDE')
    lines.insert(k + 1, '\textern\t%s' % name)


FN_ADDR_RE = re.compile(r'\b(?:low|high)\s*\(?\s*(_[A-Za-z]\w*)')
LINE_RE = re.compile(r'^;\s*\.line\s+\d+;\s*"([^"]*)"\s*(.*)$')


def fnptr_params(texts):
    """Functions whose address is taken and that take parameters: [(name, file:line text)]."""
    taken = set()
    for t in texts.values():
        taken |= set(FN_ADDR_RE.findall(t))
    bad = []
    for f, t in texts.items():
        lines = t.split('\n')
        for i, l in enumerate(lines):
            m = re.match(r'^(_[A-Za-z]\w*):\s*$', l)
            if not m or m.group(1) not in taken:
                continue
            name = m.group(1)[1:]
            for l2 in lines[i + 1:i + 8]:
                lm = LINE_RE.match(l2)
                if lm:
                    pm = re.search(r'\b' + re.escape(name) + r'\s*\(([^)]*)\)', lm.group(2))
                    if pm and pm.group(1).strip() not in ('', 'void'):
                        bad.append((name, f'{lm.group(1)}: {lm.group(2).strip()}'))
                    break
    return bad


def main():
    files = [a for a in sys.argv[1:] if not a.startswith('--')]
    bad = fnptr_params({f: open(f).read() for f in files})
    if bad:
        for name, where in bad:
            print(f'error: {name}() is used through a function pointer and has parameters ({where})', file=sys.stderr)
        print('  SDCC\'s pic14 port does not pass arguments through function pointers (they arrive as garbage).\n'
              '  Pass the values in global variables and give the function a (void) parameter list.', file=sys.stderr)
        sys.exit(1)
    names = ('negative-shift branches', 'IRP writes', 'constant-tag pointer reads', 'switch RETLW tables',
             'XORLW 0')
    total = [0] * len(names)
    for f in files:
        lines = open(f).read().split('\n')
        n = [drop_negative_shift(lines), drop_irp(lines), gptr_get1(lines), switch_retlw(lines),
             drop_xorlw0(lines)]
        if any(n):
            if '__fmd_cjmp' in '\n'.join(lines):
                add_extern(lines, '__fmd_cjmp')
            open(f, 'w', newline='\n').write('\n'.join(lines))
        total = [a + b for a, b in zip(total, n)]
    if '--stats' in sys.argv:
        print('peephole: ' + ', '.join(f'{n} {w}' for n, w in zip(total, names)), file=sys.stderr)


if __name__ == '__main__':
    main()
