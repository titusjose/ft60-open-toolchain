import collections
from base_solve import bls, DC
imgs = {'Ver1': r'D:\FMDIDE3.1.1.8\Update\Ver1\AppUpdate.bin',
        'Ver32bit': r'D:\FMDIDE3.1.1.8\Update\Ver32bit\AppUpdate32bit.bin',
        '3in1': r'D:\FMDIDE3.1.1.8\Update\Ver3in1\AppUpdate3in1.bin',
        'FMD3in1': r'D:\FMDIDE3.1.1.8\Update\Ver3in1\AppUpdateFMD3in1.bin'}
targets = collections.Counter(t for _, t in bls(DC))
for name, p in imgs.items():
    FW = open(p, 'rb').read()
    pro = [a for a in range(0, len(FW) - 1, 2) if FW[a + 1] == 0xB5 or (FW[a + 1] & 0xFE) == 0xB4 or FW[a:a + 2] == b'\x2d\xe9']
    cnt = collections.Counter()
    for t, n in targets.items():
        for a in pro:
            cnt[a - t] += n
    print(name, 'prologues', len(pro), 'best deltas', [(h, hex(d)) for d, h in cnt.most_common(4)], 'of', sum(targets.values()))
