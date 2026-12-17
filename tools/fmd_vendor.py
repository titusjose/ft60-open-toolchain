"""Helpers to drive the vendor FMDCC toolchain (clang 3.7 fork + lld fmd16) for reverse engineering."""
import os, subprocess, sys, tempfile
sys.path.insert(0, os.path.dirname(__file__))
from pic14dis import read_hex

# FMD's IDE folder (env FMD_IDE_DIR); its compiler is in the IDE's FMDCC subfolder. The older variable FMDCC (the
# compiler folder itself) is still accepted.
FMD = os.environ.get('FMDCC') or os.path.join(os.environ.get('FMD_IDE_DIR', r'D:\FMDIDE3.1.1.8'), 'FMDCC')
CLANG = os.path.join(FMD, 'bin', 'clang.exe')
LLD = os.path.join(FMD, 'bin', 'lld.exe')
LIB = os.path.join(FMD, 'lib', 'fmdcc-stdlib-sp.a')

def cc_flags(chip='FT60F01X', cid=0, arch=0):
    # exactly what FMDIDE 3.1.1.8 passes (from its build log)
    return ['-cc1', '-triple', 'fmd16', '-x', 'c', '-std=c89', '-fno-signed-char', '-fmd-extensions',
            '-fno-caret-diagnostics', '-D', '_FMDCC_=1', f'-fmdarch={arch}', '-fmdcid', str(cid), '-chip', chip,
            '-D', f'_{chip}', '-I', os.path.join(FMD, 'include')]

def build(csrc, chip='FT60F01X', cid=0, arch=0, workdir=None, extra=()):
    """Compile+link C source; returns (asm_text, words_dict, log)."""
    wd = workdir or tempfile.mkdtemp(prefix='fmd_')
    c = os.path.join(wd, 'x.c'); open(c, 'w').write(csrc)
    log = ''
    r = subprocess.run([CLANG] + cc_flags(chip, cid, arch) + list(extra) + ['-S', c, '-o', os.path.join(wd, 'x.s')], capture_output=True, text=True); log += r.stderr
    r = subprocess.run([CLANG] + cc_flags(chip, cid, arch) + list(extra) + ['-emit-obj', c, '-o', os.path.join(wd, 'x.o')], capture_output=True, text=True); log += r.stderr
    for stub in ('x.PRJ', 'varloc.map', 'constInit.map'):   # lld only writes map/summary inside an IDE project dir
        open(os.path.join(wd, stub), 'a').close()
    r = subprocess.run([LLD, '-flavor', 'fmd16', '-g', '-chip', chip, '-hex', os.path.join(wd, 'x.hex'), '-map', os.path.join(wd, 'x.map'), os.path.join(wd, 'x.o')],
                       capture_output=True, text=True, cwd=wd)  # linker picks the runtime lib itself, as in the IDE
    log += r.stdout + r.stderr
    asm = open(os.path.join(wd, 'x.s')).read() if os.path.exists(os.path.join(wd, 'x.s')) else ''
    words = read_hex(os.path.join(wd, 'x.hex')) if os.path.exists(os.path.join(wd, 'x.hex')) else {}
    return asm, words, log


def ram_used(log):
    """Data-space bytes from the vendor linker's Memory Summary (None if absent)."""
    import re
    m = re.search(r'Data space\s+used\s+\w+H\((\d+)\)', log)
    return int(m.group(1)) if m else None
