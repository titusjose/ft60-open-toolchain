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


def main():
    files = [a for a in sys.argv[1:] if not a.startswith('--')]
    total = 0
    for f in files:
        lines = open(f).read().split('\n')
        n = drop_negative_shift(lines)
        if n:
            open(f, 'w', newline='\n').write('\n'.join(lines))
        total += n
    if '--stats' in sys.argv:
        print(f'peephole: {total} negative-shift branches removed', file=sys.stderr)


if __name__ == '__main__':
    main()
