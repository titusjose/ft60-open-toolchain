"""Disassemble an FMD FT60Fxxx (baseline core) Intel HEX file.

usage: python fmddis.py file.hex [--pic]     (--pic: input is PIC14-encoded)
"""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from fmdconv import pic14_to_fmd, read_ihex, Unsupported
from pic14dis import dis as pic14_dis

# inverse table: FMD word -> PIC14 word (canonical encodings only)
_INV = {}
for _w in range(0x4000):
    try:
        _f = pic14_to_fmd(_w)
    except Unsupported:
        continue
    _INV.setdefault(_f, _w)


def fmd_to_pic14(w):
    return _INV.get(w)


def dis(w):
    """Return (fmd_mnemonic, operands, microchip_mnemonic) for an FMD word."""
    p = fmd_to_pic14(w & 0x3FFF)
    if p is None:
        return '.dw', f'0x{w:04X}', '?'
    fmd, mc, arg = pic14_dis(p)
    return fmd, arg, mc


def main():
    words = read_ihex(sys.argv[1])
    if '--pic' in sys.argv:
        words = {a: pic14_to_fmd(w) if a < 0x2000 else w for a, w in words.items()}
    for a, w in sorted(words.items()):
        if a >= 0x2000:
            print(f'{a:04X}: {w:04X}  (config/eeprom)')
            continue
        m, arg, mc = dis(w)
        print(f'{a:04X}: {w:04X}  {m:7s} {arg:14s} ; {mc}')


if __name__ == '__main__':
    main()
