"""Check a WCH-Link firmware image for the CMSIS-DAP quirks that matter to tools/dapprog.py.

usage: python tools/re_wchlink/dap_quirks.py <FIRMWARE_xxx.bin> [--base 0x2000] [--objdump <riscv objdump>]

The firmware images ship with MounRiver Studio (not redistributable, not in this repo), e.g.
  <MounRiver>/resources/app/resources/win32/components/WCH/Others/SWDTool/default/Firmware_Link/FIRMWARE_CH32V305.bin
(WCH-LinkE, CH32V305). They are raw RISC-V images; the app is linked at 0x2000 (the IAP loader sits below it;
WCH-LinkE-APP-IAP.bin = loader + this image at offset 0x2000). The objdump is MounRiver's
  .../Toolchain/RISC-V Embedded GCC12/bin/riscv-wch-elf-objdump.exe

What it does (see docs/PROGRAMMER.md, "WCH-LinkE firmware facts", for the 2026-12-17 results):
 1. finds the DAP command dispatcher: a jump table bounded by 29 (commands 0x00..0x1D). If the bound is >= 0x7F the
    firmware has DAP_ExecuteCommands and none of the single-command workarounds are needed.
 2. prints the handler address per command.
 3. DAP_SWJ_Pins (0x10): GPIO pins per CMSIS-DAP bit, and whether it calls a subroutine when the value byte equals
    0x80 (the ARM software reset over SWD that dapprog.py avoids by setting value bit 6).
 4. DAP_Delay (0x09): whether the handler calls anything at all (WCH-LinkE: it only writes the status).
 5. DAP_SWJ_Sequence (0x12): prints the bit routine so the bit order / edge order can be checked.
Only disassembly and register addresses are printed; nothing from the image is written to disk.
"""
import argparse, os, re, struct, subprocess, sys, tempfile

DEFAULT_OBJDUMP = r'D:/MounRiver/MounRiver_Studio3/resources/app/resources/win32/components/WCH/Toolchain/RISC-V Embedded GCC12/bin/riscv-wch-elf-objdump.exe'
GPIO = {0x40010800: 'GPIOA', 0x40010C00: 'GPIOB', 0x40011000: 'GPIOC', 0x40011400: 'GPIOD'}
NAMES = {0x00: 'Info', 0x02: 'Connect', 0x03: 'Disconnect', 0x05: 'Transfer', 0x06: 'TransferBlock',
         0x09: 'Delay', 0x0A: 'ResetTarget', 0x10: 'SWJ_Pins', 0x11: 'SWJ_Clock', 0x12: 'SWJ_Sequence',
         0x13: 'SWD_Configure', 0x1D: 'SWD_Sequence', 0x7E: 'QueueCommands', 0x7F: 'ExecuteCommands'}


def disasm(path, base, objdump):
    out = subprocess.run([objdump, '-D', '-b', 'binary', '-m', 'riscv:rv32', '-M', 'no-aliases,numeric',
                          f'--adjust-vma={base:#x}', path], capture_output=True, text=True, check=True).stdout
    ins = []
    for l in out.splitlines():
        m = re.match(r'\s+([0-9a-f]+):\t[0-9a-f ]+\t(\S+)\s*(.*)', l)
        if m:
            ins.append((int(m.group(1), 16), m.group(2), m.group(3).strip()))
    return ins


def find_tables(ins, fw, base):
    """(dispatch address, table address, bound) for every 'c.jr xN' fed by a table load"""
    res = []
    for i, (a, m, o) in enumerate(ins):
        if m not in ('c.jr', 'jalr') or o in ('x1', 'x0,0(x1)'):
            continue
        ctx = ins[max(0, i - 10):i + 1]
        tab = [re.search(r'# 0x([0-9a-f]+)', oo) for _, _, oo in ctx]
        tab = [int(t.group(1), 16) for t in tab if t]
        bound = None
        for _, mm, oo in ctx:
            mb = re.match(r'(?:c\.li|addi)\s+x\d+,(?:x0,)?(-?\d+)$', f'{mm} {oo}')
            if mb:
                bound = int(mb.group(1))
        if tab and any('lw' in mm for _, mm, _ in ctx):
            res.append((a, tab[-1], bound))
    return res


def handler_body(ins, start, n=80):
    i = next(k for k, x in enumerate(ins) if x[0] == start)
    return ins[i:i + n]


def gpio_refs(body):
    """GPIO port addresses built with lui/addi in a handler"""
    refs = set()
    for _, m, o in body:
        h = re.search(r'# 0x([0-9a-f]+)', o)
        if h and int(h.group(1), 16) in GPIO:
            refs.add(GPIO[int(h.group(1), 16)])
    return refs


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('image')
    ap.add_argument('--base', type=lambda x: int(x, 0), default=0x2000)
    ap.add_argument('--objdump', default=DEFAULT_OBJDUMP)
    a = ap.parse_args()
    fw = open(a.image, 'rb').read()
    ins = disasm(a.image, a.base, a.objdump)
    strings = [m.group().decode('utf-16le') for m in re.finditer(rb'(?:[\x20-\x7e]\x00){5,}', fw)]
    print('USB strings:', ', '.join(s for s in strings if re.search(r'(?i)dap|link|wch', s)))

    cands = [t for t in find_tables(ins, fw, a.base) if t[2] is not None and 0x10 <= t[2] <= 0x7F]
    disp = None
    for at, tab, bound in cands:
        ents = [struct.unpack_from('<I', fw, tab - a.base + 4 * k)[0] for k in range(bound + 1)]
        if all(a.base <= e < a.base + len(fw) for e in ents) and len(set(ents)) > 8:
            disp = (at, tab, bound, ents)
            break
    if not disp:
        sys.exit('no DAP dispatch table found (look for a jump table bounded by 0x1D or 0x7F by hand)')
    at, tab, bound, ents = disp
    default = max(set(ents), key=ents.count)               # unsupported commands share one handler
    print(f'dispatcher at {at:#x}, table {tab:#x}, commands 0x00..{bound:#04x}')
    print('DAP_ExecuteCommands:', 'yes' if bound >= 0x7F and ents[0x7F] != default else
          'NO: one command per USB packet (dapprog.py pipelines them and uses DAP_SWJ_Sequence for the key)')
    for k, e in enumerate(ents):
        if e != default:
            print(f'  {k:#04x} {NAMES.get(k, ""):14s} {e:#x}')

    # DAP_SWJ_Pins
    pins = handler_body(ins, ents[0x10], 140)
    print('\nDAP_SWJ_Pins: GPIO ports used:', ', '.join(sorted(gpio_refs(pins))))
    sets = [(o, aa) for aa, m, o in pins if m in ('c.lui', 'lui') and re.match(r'x\d+,0x[0-9a-f]+$', o)]
    print('  pin masks loaded (BSHR/BCR writes follow):', ', '.join(f'{o.split(",")[1]}@{aa:#x}' for o, aa in sets[:8]))
    q = [(aa, o) for aa, m, o in pins if m == 'addi' and o.endswith(',x0,128')]
    calls = [(aa, o) for aa, m, o in pins if m == 'jal' and o.startswith('x1,')]
    if q and calls:
        print(f'  QUIRK: compares the value byte with 0x80 at {q[0][0]:#x} and calls {calls[0][1].split(",")[1]} '
              '(WCH-LinkE: ARM soft reset over SWD). dapprog.py sets value bit 6 -> never exactly 0x80.')
    else:
        print('  no "value == 0x80" special case found')

    # DAP_Delay
    dl = handler_body(ins, ents[0x09], 6)
    calls = [o for _, m, o in dl if m == 'jal' and o.startswith('x1,')]
    print('\nDAP_Delay:', 'calls ' + calls[0] if calls else
          'QUIRK: no call in the handler = no wait (dapprog.py measures this at connect and waits on the host)')
    for aa, m, o in dl:
        print(f'  {aa:#x}  {m} {o}')

    # DAP_SWJ_Sequence
    sq = handler_body(ins, ents[0x12], 8)
    calls = [o for _, m, o in sq if m == 'jal' and o.startswith('x1,')]
    print('\nDAP_SWJ_Sequence handler calls', calls[0] if calls else '(inline)', '- bit routine (check: SWDIO set, '
          'CLK low (BCR), CLK high (BSHR), LSB first):')
    if calls:
        tgt = int(calls[0].split(',')[1], 16)
        for aa, m, o in handler_body(ins, tgt, 60):
            if m != 'c.addi' or o != 'x0,0':
                print(f'  {aa:#x}  {m} {o}')


if __name__ == '__main__':
    main()
