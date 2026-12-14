"""Disassembler for FMD-Link firmware (AppUpdateFMD3in1.bin @0x08002800) + chip driver (DCData @0x0800C000)."""
import struct, sys, capstone
FW = open(r'D:\FMDIDE3.1.1.8\Update\Ver3in1\AppUpdateFMD3in1.bin', 'rb').read(); FWB = 0x08002800
DC = open(r'D:\FMDIDE3.1.1.8\Update\DCData\FT60F01X.bin', 'rb').read(); DCB = 0x0800C000
md = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB + capstone.CS_MODE_MCLASS)
def region(a):
    if DCB <= a < DCB + len(DC): return DC, DCB
    if FWB <= a < FWB + len(FW): return FW, FWB
    return None, None
def word(a):
    d, b = region(a)
    return struct.unpack_from('<I', d, a - b)[0] if d else None
NAMES = {}
def name(a):
    return NAMES.get(a & ~1, f'sub_{a & ~1:08X}')
def func(a, maxn=400, quiet=False):
    d, b = region(a)
    out = []
    off = a - b
    pos = off
    n = 0
    while n < maxn and pos < len(d):
        got = False
        for ins in md.disasm(d[pos:pos + 4], b + pos, count=1):
            got = True
            txt = f'{ins.address:08X}: {ins.mnemonic:8s} {ins.op_str}'
            if ins.mnemonic.startswith('ldr') and '[pc' in ins.op_str:
                try:
                    imm = int(ins.op_str.split('#')[-1].rstrip(']'), 0)
                except ValueError:
                    imm = 0
                lit = ((ins.address + 4) & ~3) + imm
                v = word(lit)
                if v is not None:
                    txt += f'   ; ={v:#x}'
            if ins.mnemonic in ('bl', 'blx') and ins.op_str.startswith('#'):
                txt += f'   ; {name(int(ins.op_str[1:], 16))}'
            out.append(txt)
            pos += ins.size
            n += 1
            if ins.mnemonic.startswith('pop') and 'pc' in ins.op_str: n = maxn
            if ins.mnemonic == 'bx' and ins.op_str == 'lr': n = maxn
        if not got:
            out.append(f'{b + pos:08X}: .hword {struct.unpack_from("<H", d, pos)[0]:#06x}')
            pos += 2; n += 1
    if not quiet:
        print('\n'.join(out))
    return out
if __name__ == '__main__':
    func(int(sys.argv[1], 16), int(sys.argv[2]) if len(sys.argv) > 2 else 200)
