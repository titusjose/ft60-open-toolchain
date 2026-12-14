"""bankopt: remove redundant BANKSEL directives from SDCC pic14 assembly (2-bank FMD parts).

On FT60F01X all RAM (0x40-0x7F) is visible from both banks (datasheet 2.1.2: C0-FF accesses 40-7F),
and only SFRs need a particular bank. So the bank of every operand is known before linking, and
BANKSEL can be decided at the assembly level (RAM operands need no bank at all):

  * forward data-flow of "current bank" (0, 1 or unknown) through each code section's CFG
    (fall-through, skips, GOTOs to local labels);
  * unknown at section start, at labels that may be entered from elsewhere, and after CALL;
  * a BANKSEL whose target equals the known current bank is deleted, unless it directly follows a
    skip instruction (deleting it would change what gets skipped);
  * every other BANKSEL is replaced by the equivalent explicit BCF/BSF STATUS,5 (same size);
  * sections that use '$'-relative operands are left untouched.

usage: python bankopt.py file.asm [--header sdk/ft60f01x/ft60f01x.h] [-o out.asm] [--stats]
"""
import argparse, re, sys

SKIPS = {'BTFSC', 'BTFSS', 'DECFSZ', 'INCFSZ'}
NO_FALLTHROUGH = {'GOTO', 'RETURN', 'RETLW', 'RETFIE'}
UNKNOWN, TOP = 'U', None          # TOP = not yet reached


def sfr_banks(header):
    """symbol -> bank, from the generated SDCC header (extern __at(0x0085) __sfr TRISA; ...)."""
    banks = {}
    for m in re.finditer(r'__at\((0x[0-9A-Fa-f]+)\)\s+(?:volatile\s+)?\w+\s+(\w+);', open(header).read()):
        banks['_' + m.group(2)] = (int(m.group(1), 16) >> 7) & 1
    return banks


class Line:
    __slots__ = ('text', 'label', 'op', 'args', 'section')

    def __init__(self, text):
        self.text, self.label, self.op, self.args, self.section = text, None, None, '', False
        body = text.split(';', 1)[0].rstrip()
        if not body.strip():
            return
        if not body[0].isspace():
            m = re.match(r'^([\w.$?@]+):\s*(.*)$', body)
            if m:
                self.label = m.group(1)
                body = '\t' + m.group(2) if m.group(2) else ''
            else:
                toks = body.split()
                if len(toks) >= 2 and toks[1].lower() in ('code', 'udata', 'udata_ovr', 'udata_shr', 'idata', 'code_pack'):
                    self.section = True
                return
        toks = body.strip().split(None, 1)
        if toks:
            self.op = toks[0].upper()
            self.args = toks[1].strip() if len(toks) > 1 else ''


MIRRORED = {'INDF', 'PCL', 'STATUS', 'FSR', 'PCLATH', 'INTCON'}   # visible in both banks
ANY = 'ANY'          # mirrored SFR: works in either bank, never needs a switch
RAM = 'RAM'          # GPR: works in either bank; if the bank is unknown we still pin it to 0 for later SFRs


def target_bank(sym, sfr, absolute):
    """Bank needed to access `sym`. FT60F01X datasheet 2.1.2: all GPR 0x40-0x7F is also visible at
    0xC0-0xFF, so RAM works from either bank (ANY); only SFRs need a specific bank."""
    sym = sym.strip().lstrip('(').split('+')[0].strip().rstrip(')')
    base = sym.lstrip('_')
    if base in MIRRORED or (base.endswith('bits') and base[:-4] in MIRRORED):
        return ANY
    if sym in sfr:
        return sfr[sym]
    if sym in absolute:
        return absolute[sym]       # absolute (__at) data: bank from its address (RAM handled by caller)
    return RAM                     # relocatable RAM: linker places it in 0x40-0x7F (common to both banks)


def optimize(lines, sfr, stats):
    # absolute data sections:  NAME udata 0xADDR  followed by  sym res n
    absolute, cur = {}, None
    for ln in lines:
        m = re.match(r'^\S+\s+(?:udata|idata)\s+(0x[0-9A-Fa-f]+)', ln.text)
        if m:
            cur = int(m.group(1), 16)
            continue
        if cur is not None:
            m2 = re.match(r'^(\w+)\s+res\s+(\d+)', ln.text)
            if m2:
                absolute[m2.group(1)] = RAM if (cur & 0x7F) >= 0x40 else (cur >> 7) & 1
                cur += int(m2.group(2))
            elif ln.text.strip() and not ln.text.startswith(';'):
                cur = None

    # split into code regions at section directives
    regions, start = [], 0
    for i, ln in enumerate(lines):
        if ln.section:
            regions.append((start, i)); start = i + 1
    regions.append((start, len(lines)))
    deleted = set()
    for a, b in regions:
        idx = [i for i in range(a, b) if lines[i].op or lines[i].label]
        if not any(lines[i].op for i in idx):
            continue
        if any('$' in lines[i].args for i in idx if lines[i].op and lines[i].op not in ('PAGESEL', 'BANKSEL')):
            continue
        instrs = [i for i in idx if lines[i].op]
        pos = {i: k for k, i in enumerate(instrs)}
        # labels -> index of next instruction
        label_at, refs = {}, {}
        for i in idx:
            if lines[i].label:
                nxt = next((j for j in instrs if j > i), None)
                label_at[lines[i].label] = nxt
        for i in instrs:
            for tok in re.findall(r'[\w.?@]+', lines[i].args):
                if tok in label_at:
                    refs.setdefault(tok, []).append(i)
        # labels with non-GOTO references, or that look global/entry, are unknown on entry
        entry_unknown = set()
        for lab, j in label_at.items():
            if j is None:
                continue
            if any(lines[r].op != 'GOTO' for r in refs.get(lab, [])) or not re.match(r'^_\d+_DS_$', lab):
                entry_unknown.add(j)
        # predecessor edges
        preds = {i: [] for i in instrs}
        for k, i in enumerate(instrs):
            op = lines[i].op
            if op not in NO_FALLTHROUGH and k + 1 < len(instrs):
                preds[instrs[k + 1]].append(i)
            if op in SKIPS and k + 2 < len(instrs):
                preds[instrs[k + 2]].append(i)
            if op == 'GOTO':
                tgt = lines[i].args.split()[0] if lines[i].args else ''
                j = label_at.get(tgt)
                if j is not None:
                    preds[j].append(i)
        has_label = set(j for j in label_at.values() if j is not None)

        def transfer(i, s):
            ln = lines[i]
            op, args = ln.op, ln.args.replace(' ', '').upper()
            if op == 'BANKSEL':
                t = target_bank(ln.args, sfr, absolute)
                k = pos[i]
                after_skip = k > 0 and lines[instrs[k - 1]].op in SKIPS
                if t == ANY:
                    return (s if s == 0 else UNKNOWN) if after_skip else s
                if t == RAM:
                    if after_skip:
                        return s if s == 0 else UNKNOWN
                    return s if s in (0, 1) else 0          # unknown: emit BCF to pin bank 0
                if after_skip and s != t:
                    return UNKNOWN
                return t
            if op in ('BCF', 'BSF') and args in ('STATUS,5', 'STATUS,RP0', '0X03,5', '3,5'):
                return 0 if op == 'BCF' else 1
            if op == 'CLRF' and args in ('STATUS', '0X03', '3'):
                return 0
            if op == 'CALL':
                return UNKNOWN
            if re.match(r'^(STATUS|0X03|3)(,|$)', args) and op in ('MOVWF', 'SWAPF', 'XORWF', 'IORWF', 'ANDWF',
                                                                    'ADDWF', 'SUBWF', 'INCF', 'DECF', 'COMF', 'RRF', 'RLF'):
                if op == 'MOVWF' or args.endswith(',F') or args.endswith(',1'):
                    return UNKNOWN
            return s

        state_in = {i: TOP for i in instrs}
        if instrs:
            state_in[instrs[0]] = UNKNOWN
        changed = True
        while changed:
            changed = False
            for i in instrs:
                if i == instrs[0] or i in entry_unknown:
                    new = UNKNOWN
                else:
                    vals = [transfer(p, state_in[p]) for p in preds[i] if state_in[p] is not TOP]
                    if not vals:
                        new = TOP
                    elif all(v == vals[0] for v in vals):
                        new = vals[0]
                    else:
                        new = UNKNOWN
                if new != state_in[i]:
                    state_in[i] = new; changed = True

        for k, i in enumerate(instrs):
            ln = lines[i]
            if ln.op != 'BANKSEL':
                continue
            t = target_bank(ln.args, sfr, absolute)
            after_skip = k > 0 and lines[instrs[k - 1]].op in SKIPS
            stats['banksel'] += 1
            if t == RAM:
                if state_in[i] in (0, 1) and not after_skip:
                    deleted.add(i); stats['removed'] += 1
                else:
                    ln.text = f'\tBCF\tSTATUS,5\t; banksel {ln.args} (RAM: pin bank 0)'
                continue
            if (t == ANY or state_in[i] == t) and not after_skip:
                deleted.add(i); stats['removed'] += 1
            else:
                ln.text = f'\t{"BSF" if t == 1 else "BCF"}\tSTATUS,5\t; banksel {ln.args}'
    return [ln.text for i, ln in enumerate(lines) if i not in deleted]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('asm')
    ap.add_argument('--header', default=None)
    ap.add_argument('-o', '--output')
    ap.add_argument('--stats', action='store_true')
    a = ap.parse_args()
    sfr = sfr_banks(a.header) if a.header else {}
    lines = [Line(t) for t in open(a.asm).read().split('\n')]
    stats = {'banksel': 0, 'removed': 0}
    out = optimize(lines, sfr, stats)
    open(a.output or a.asm, 'w', newline='\n').write('\n'.join(out))
    if a.stats:
        print(f'{a.asm}: {stats["removed"]}/{stats["banksel"]} BANKSEL removed', file=sys.stderr)


if __name__ == '__main__':
    main()
