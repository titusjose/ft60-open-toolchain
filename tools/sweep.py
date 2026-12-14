from fmd_vendor import build
import sys
arch = int(sys.argv[1]) if len(sys.argv) > 1 else 0
chip = sys.argv[2] if len(sys.argv) > 2 else 'FT60F01X'
cid = int(sys.argv[3]) if len(sys.argv) > 3 else 0
fd = ['ADDWR','ANDWR','COMR','DECR','DECRSZ','INCR','INCRSZ','IORWR','LDR','RLR','RRR','SUBWR','SWAPR','XORWR']
tests = []
for m in fd:
    tests += [f'{m} 0x00, 0', f'{m} 0x7F, 0', f'{m} 0x00, 1', f'{m} 0x55, 1']
for m in ['STR','CLRR']:
    tests += [f'{m} 0x00', f'{m} 0x7F', f'{m} 0x2A']
for m in ['BCR','BSR','BTSC','BTSS']:
    tests += [f'{m} 0x00, 0', f'{m} 0x7F, 0', f'{m} 0x00, 7', f'{m} 0x2A, 5']
for m in ['ADDWI','ANDWI','IORWI','LDWI','RETW','SUBWI','XORWI']:
    tests += [f'{m} 0x00', f'{m} 0xFF', f'{m} 0x5A']
tests += ['CLRW','NOP','RET','RETI','SLEEP','CLRWDT','OPTION','TRIS 5','TRIS 6','TRIS 7']
tests += ['LCALL 0x000', 'LCALL 0x3FF', 'LCALL 0x155', 'LJUMP 0x000', 'LJUMP 0x3FF', 'LJUMP 0x2AA']
res = {}
for t in tests:
    src = 'void main(void){ __asm__("LDWI 0xA5"); __asm__("LDWI 0xA5"); __asm__("%s"); __asm__("LDWI 0x5A"); }' % t
    asm, w, log = build(src, chip=chip, cid=cid, arch=arch)
    seq = [w[a] for a in sorted(w)]
    try:
        i = seq.index(0x2AA5); j = seq.index(0x2A5A, i)
        enc = seq[i+2:j]
        print(f'{t:20s} -> {" ".join("%04X" % x for x in enc)}')
    except ValueError:
        err = [l for l in log.splitlines() if 'error' in l.lower()][:1]
        print(f'{t:20s} -> FAIL {err}')
