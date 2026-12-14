import re, fl, fl_named  # noqa (fl_named sets names)
d, b = fl.DC, fl.DCB
starts = sorted({b + a for a in range(0, len(d) - 1, 2) if d[a + 1] == 0xB5})
KEEP = ('send_cmd5', 'set_mode', 'wr_msb', 'wr_lsb', 'reset_addr', 'cmd05', 'read_msb', 'read_lsb',
        'delay_us', 'delay_ms', 'vdd_', 'send_key16', 'send_bits', 'blx')
out = []
for s in starts:
    L = fl.func(s, 400, quiet=True)
    regs = {}
    steps = []
    for l in L:
        code = l.split(';')[0]
        m = re.match(r'[0-9A-F]+: (movs|mov)\s+(r\d), #(0x[0-9a-f]+|\d+)', code)
        if m:
            regs[m.group(2)] = int(m.group(3), 0)
        m = re.match(r'[0-9A-F]+: ldr\s+(r\d), \[pc', code)
        if m and '=' in l:
            regs[m.group(1)] = int(l.split('=')[-1], 16)
        if ' bl ' in l or 'blx' in l:
            nm = l.split(';')[-1].strip() if ';' in l else code.split()[-1]
            if any(k in nm for k in KEEP) or 'blx' in code:
                a0 = regs.get('r0')
                steps.append(f'{nm.split("(")[0].split("[")[0]}({a0:#x})' if a0 is not None else nm.split('(')[0])
            regs.pop('r0', None)
    if steps:
        out.append(f'{s:08X}: ' + ' '.join(steps))
print('\n'.join(out))
