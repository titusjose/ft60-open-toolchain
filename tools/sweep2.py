from fmd_vendor import build
import sys
arch = int(sys.argv[1])
tests = ['LSLF 0x42, 0','LSLF 0x42, 1','LSRF 0x42, 0','LSRF 0x42, 1','ASRF 0x42, 0','ASRF 0x43, 1',
         'RLF 0x42, 1','RRF 0x42, 1','ADDWFC 0x42, 0','ADDWFC 0x42, 1','SUBWFB 0x42, 0','SUBWFB 0x43, 1',
         'MOVLP 0x03','MOVLB 0x01','BRA 0x10','BRW','CALLW','RESET','ADDFSR 0, 5','ADDFSR 1, 5',
         'MOVIW 0','MOVWI 0','CTLIO 5','STTMD','RETI']
for t in tests:
    src = 'void main(void){ __asm__("LDWI 0xA5"); __asm__("LDWI 0xA5"); __asm__("%s"); __asm__("LDWI 0x5A"); }' % t
    asm, w, log = build(src, arch=arch)
    seq = [w[a] for a in sorted(w)]
    try:
        i = seq.index(0x2AA5); j = seq.index(0x2A5A, i)
        print(f'{t:20s} -> {" ".join("%04X" % x for x in seq[i+2:j])}')
    except ValueError:
        err = [l.split("error:")[-1] for l in log.splitlines() if 'error' in l.lower()][:1]
        print(f'{t:20s} -> FAIL {err}')
