"""Linear sweep of the driver + firmware for constant stores into the driver's parameter block.
This found the per-area mode table (driver init 0x0800DC7E) and the default timings (0x0800E4D4).
Prologue-based scans miss it: the init routine is a leaf function with no push."""
import re, capstone
import fl
md = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB + capstone.CS_MODE_MCLASS)
LO, HI = 0x200000C0, 0x200000EF
for name, d, b in (('DC', fl.DC, fl.DCB), ('FW', fl.FW, fl.FWB)):
    regs, pos = {}, 0
    while pos < len(d) - 2:
        got = list(md.disasm(d[pos:pos + 4], b + pos, count=1))
        if not got:
            pos += 2; regs = {}; continue
        i = got[0]; t = f'{i.mnemonic} {i.op_str}'
        m = re.match(r'ldr (r\d), \[pc, #(0x[0-9a-f]+|\d+)\]', t)
        if m:
            w = fl.word(((i.address + 4) & ~3) + int(m.group(2), 0))
            if w is not None: regs[m.group(1)] = w
        m = re.match(r'movs (r\d), #(0x[0-9a-f]+|\d+)', t)
        if m: regs[m.group(1)] = int(m.group(2), 0)
        m = re.match(r'(strb|strh|str) (r\d), \[(r\d)(?:, #(0x[0-9a-f]+|\d+))?\]', t)
        if m and m.group(3) in regs:
            a = regs[m.group(3)] + (int(m.group(4), 0) if m.group(4) else 0)
            if LO <= a <= HI or 0x20000268 <= a <= 0x2000026A:
                print(name, f'{i.address:08X}', t, f'-> {a:#x} =', hex(regs[m.group(2)]) if m.group(2) in regs else '?')
        if i.mnemonic in ('bl', 'blx', 'b', 'bx') or i.mnemonic.startswith('pop'):
            regs = {}
        pos += i.size
