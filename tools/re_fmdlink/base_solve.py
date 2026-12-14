import struct
FW = open(r'D:\FMDIDE3.1.1.8\Update\Ver1\AppUpdate.bin','rb').read()
DC = open(r'D:\FMDIDE3.1.1.8\Update\DCData\FT60F01X.bin','rb').read()
def bls(d):
    out = []
    for i in range(0, len(d) - 3, 2):
        h1, h2 = struct.unpack_from('<HH', d, i)
        if (h1 & 0xF800) == 0xF000 and (h2 & 0xD000) == 0xD000:
            s = (h1 >> 10) & 1; imm10 = h1 & 0x3FF; j1 = (h2 >> 13) & 1; j2 = (h2 >> 11) & 1; imm11 = h2 & 0x7FF
            i1 = 1 - (j1 ^ s); i2 = 1 - (j2 ^ s)
            off = (s << 24) | (i1 << 23) | (i2 << 22) | (imm10 << 12) | (imm11 << 1)
            if s: off -= 1 << 25
            out.append((i, i + 4 + off))      # (source offset, target relative to image base)
    return out
def is_entry(d, o):
    return 0 <= o < len(d) - 1 and (d[o + 1] == 0xB5 or (d[o + 1] & 0xFE) == 0xB4 or d[o:o + 2] == b'\x2d\xe9')
fwb = bls(FW)
# FW internal calls are base-independent; report how many land on prologues (sanity)
print('FW BLs', len(fwb), 'internal->prologue', sum(is_entry(FW, t) for _, t in fwb))
# solve FW base from its vector table: vectors point at code inside image
vt = struct.unpack_from('<16I', FW, 0)
best = []
for base in range(0x08000000, 0x08040000, 0x400):
    ok = sum(1 for v in vt[1:] if v and base <= v < base + len(FW))
    if ok >= 6: best.append((ok, hex(base)))
print('FW base candidates by vector table:', sorted(best)[-5:])
# DC base: BL targets outside DC must hit FW prologues
dcb = bls(DC)
print('DC BLs', len(dcb))
for fwbase in [0x08010000, 0x0800C000, 0x08008000, 0x08004000, 0x08000000]:
    res = []
    for dcbase in list(range(0x08000000, 0x08080000, 0x400)) + list(range(0x20000000, 0x20010000, 0x100)):
        ext = [dcbase + t for _, t in dcb if not (0 <= t < len(DC))]
        hit = sum(1 for a in ext if is_entry(FW, a - fwbase))
        internal = sum(1 for _, t in dcb if 0 <= t < len(DC) and is_entry(DC, t))
        res.append((hit, internal, len(ext), hex(dcbase)))
    res.sort(reverse=True)
    print('fw', hex(fwbase), 'best dc bases:', res[:3])
