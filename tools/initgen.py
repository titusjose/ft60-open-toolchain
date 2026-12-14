"""initgen: initialise C globals with straight-line code instead of gplink's _cinit table.

SDCC emits initialised globals as idata sections (`db` values); crt0 then needs a ~45-word table
interpreter plus 1 ROM word per byte and 6 per entry. For small amounts of data, direct code is
smaller and much faster:   movlw value / movwf (sym + k)   (zero bytes are skipped: crt0 clears RAM).

Whole-program decision: if direct code is smaller than the table method, every module's idata
sections become udata, each module gets a routine __fmd_init_<n>, and <out.inc> gets the calls
that crt0 includes (assembled with -D CRT0_INIT). Otherwise nothing is changed.

usage: python initgen.py out.inc module1.asm [module2.asm ...] [--stats]
"""
import re, sys

SEC_RE = re.compile(r'^(\S+)\s+(code|udata|udata_ovr|udata_shr|idata)\b(.*)$')


def parse_idata(text):
    """-> list of (section_line_index, [(label, [byte exprs])]); None if something is not understood."""
    lines = text.split('\n')
    out, cur = [], None
    for i, l in enumerate(lines):
        body = l.split(';', 1)[0].rstrip()
        m = SEC_RE.match(body)
        if m:
            cur = [i, []] if m.group(2) == 'idata' else None
            if cur:
                out.append(cur)
            continue
        if cur is None or not body.strip():
            continue
        if not body[0].isspace():
            cur[1].append([body.strip().rstrip(':'), []])
            continue
        toks = body.strip().split(None, 1)
        if toks[0].lower() != 'db' or not cur[1] or '"' in body or "'" in body:
            return None
        cur[1][-1][1] += [x.strip() for x in toks[1].split(',')]
    return out


def parse_bss(text):
    """[(label, size)] of relocatable user globals without initialiser (SDCC 'UD_*  udata')."""
    out, on = [], False
    for l in text.split('\n'):
        body = l.split(';', 1)[0].rstrip()
        m = SEC_RE.match(body)
        if m:
            on = m.group(2) == 'udata' and m.group(1).startswith('UD_') and not m.group(3).strip()
            continue
        if on:
            mm = re.match(r'^(\w+)\s+res\s+(\d+)', body)
            if mm:
                out.append((mm.group(1), int(mm.group(2))))
    return out


def value(expr):
    try:
        return int(expr, 0) & 0xFF
    except ValueError:
        return None


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    out_inc, mods = args[0], args[1:]
    import os
    flag_file = os.path.join(os.path.dirname(out_inc), 'fmd_crt0.def')
    if os.path.exists(flag_file):
        os.remove(flag_file)
    data = {}
    for m in mods:
        p = parse_idata(open(m).read())
        if p is None:
            open(out_inc, 'w').write('')
            return
        if p:
            data[m] = p
    entries = sum(len(items) for p in data.values() for _, items in p)
    nbytes = sum(len(v) for p in data.values() for _, items in p for _, v in items)
    nonzero = sum(1 for p in data.values() for _, items in p for _, v in items for e in v if value(e) != 0)
    direct_cost = 2 * nonzero + 2 * len(data)          # movlw+movwf per byte, call+return per module
    table_cost = 45 + nbytes + 6 * entries + 2
    bss = {m: parse_bss(open(m).read()) for m in mods}
    bss_bytes = sum(sz for v in bss.values() for _, sz in v)
    use_direct = bool(data) and direct_cost < table_cost
    # crt0's clear loop is 7 words / ~5 cycles per byte of all 64; explicit CLRFs are 1 word/1 cycle each
    zero_list = (use_direct or not data) and bss_bytes + (sum(1 for p in data.values() for _, items in p
                                                             for _, v in items for e in v if value(e) == 0)
                                                         if use_direct else 0) <= 7
    if not use_direct and not zero_list:
        open(out_inc, 'w').write('')
        if '--stats' in sys.argv and data:
            print(f'initgen: keeping _cinit table ({nbytes} bytes)', file=sys.stderr)
        return
    if not use_direct:
        data = {}
    if zero_list:
        open(flag_file, 'w').write('NOCLEAR\n')
    calls = []
    for n, m in enumerate(sorted(set(data) | ({m for m, v in bss.items() if v} if zero_list else set()))):
        p = data.get(m, [])
        lines = open(m).read().split('\n')
        code = [f'S_fmd_init_{n}\tcode', f'__fmd_init_{n}:']
        last_w = None
        for sec_i, items in p:
            for label, vals in items:
                for k, e in enumerate(vals):
                    v = value(e)
                    if v == 0:
                        if zero_list:
                            code.append(f'\tCLRF\t({label} + {k})' if k else f'\tCLRF\t{label}')
                        continue
                    if last_w is None or e != last_w:
                        code.append(f'\tMOVLW\t{e}')
                        last_w = e
                    code.append(f'\tMOVWF\t({label} + {k})' if k else f'\tMOVWF\t{label}')
        if zero_list:
            for lab, sz in bss.get(m, []):
                for k in range(sz):
                    code.append(f'\tCLRF\t({lab} + {k})' if k else f'\tCLRF\t{lab}')
        code.append('\tRETURN')
        # rewrite idata sections as udata
        sec_lines = {sec_i for sec_i, _ in p}
        res_for = {label: len(vals) for _, items in p for label, vals in items}
        new, in_id = [], False
        for i, l in enumerate(lines):
            if i in sec_lines:
                new.append(re.sub(r'\bidata\b', 'udata', l, count=1)); in_id = True; continue
            if in_id:
                body = l.split(';', 1)[0].rstrip()
                if SEC_RE.match(body):
                    in_id = False
                elif body and not body[0].isspace():
                    lab = body.strip().rstrip(':')
                    new.append(f'{lab}\tres\t{res_for[lab]}'); continue
                elif body.strip().lower().startswith('db'):
                    continue
            new.append(l)
        # append the init routine before the final 'end'
        end_i = max(i for i, l in enumerate(new) if re.match(r'^\s+end\s*$', l, re.I))
        new[end_i:end_i] = [f'\tglobal\t__fmd_init_{n}'] + code
        open(m, 'w', newline='\n').write('\n'.join(new))
        calls.append(n)
    with open(out_inc, 'w', newline='\n') as f:
        for n in calls:
            f.write(f'\textern\t__fmd_init_{n}\n\tcall\t__fmd_init_{n}\n')
    if '--stats' in sys.argv:
        print(f'initgen: {nonzero} init bytes as code ({direct_cost} words vs {table_cost} for the table)', file=sys.stderr)


if __name__ == '__main__':
    main()
