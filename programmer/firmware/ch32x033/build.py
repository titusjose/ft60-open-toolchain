"""Build the CH32X033 fmdprog firmware with WCH's RISC-V GCC (MounRiver Studio's toolchain).

Inputs fetched at build time (not committed):
  * CH32X033 SDK template (Core, Debug, Ld, Peripheral, Startup) from MounRiver Studio's SDK zip
  * USB CDC device stack from WCH's examples: github.com/openwch/ch32x035
    EVT/EXAM/USB/USBFS/DEVICE/SimulateCDC/User (everything except main.c and UART.c)

usage: python build.py [--mrs DIR] [--gcc DIR] [--evt DIR]
output: build/fmdprog.elf, .hex, .bin, .map
"""
import argparse, glob, os, shutil, subprocess, sys, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
MRS = r'D:\MounRiver\MounRiver_Studio3\resources\app\resources\win32\components\WCH'
DEPS = os.path.join(HERE, '.deps')
BUILD = os.path.join(HERE, 'build')
CDC_FILES = ['ch32x035_usbfs_device.c', 'ch32x035_usbfs_device.h', 'usb_desc.c', 'usb_desc.h',
             'ch32x035_it.c', 'ch32x035_it.h', 'system_ch32x035.c', 'system_ch32x035.h',
             'ch32x035_conf.h', 'UART.h']

CFLAGS = ['-march=rv32imacxw', '-mabi=ilp32', '-msmall-data-limit=8', '-mno-save-restore', '-Os',
          '-fmessage-length=0', '-fsigned-char', '-ffunction-sections', '-fdata-sections', '-fno-common',
          '-Wall', '-Wno-unused-function', '-g', '-std=gnu99']


def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        sys.exit(f'FAILED: {" ".join(cmd)}\n{r.stdout}{r.stderr}')
    if r.stderr.strip():
        print(r.stderr.strip())
    return r.stdout


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mrs', default=MRS, help='MounRiver Studio components/WCH directory')
    ap.add_argument('--gcc', help='toolchain bin dir (default: <mrs>/Toolchain/RISC-V Embedded GCC12/bin)')
    ap.add_argument('--evt', help='checkout of github.com/openwch/ch32x035 (default: clone into .deps)')
    a = ap.parse_args()

    gcc_dir = a.gcc or os.path.join(a.mrs, 'Toolchain', 'RISC-V Embedded GCC12', 'bin')
    cands = sorted(glob.glob(os.path.join(gcc_dir, 'riscv*-elf-gcc*.exe')) + glob.glob(os.path.join(gcc_dir, 'riscv*-elf-gcc')))
    cands = [c for c in cands if not any(x in os.path.basename(c) for x in ('-ar', '-nm', '-ranlib'))]
    if not cands:
        sys.exit(f'no riscv gcc in {gcc_dir}')
    gcc = cands[0]
    prefix = os.path.basename(gcc).split('-gcc')[0]
    objcopy = os.path.join(gcc_dir, prefix + '-objcopy' + ('.exe' if gcc.endswith('.exe') else ''))
    size = os.path.join(gcc_dir, prefix + '-size' + ('.exe' if gcc.endswith('.exe') else ''))

    sdk = os.path.join(DEPS, 'sdk')
    if not os.path.isdir(sdk):
        z = os.path.join(a.mrs, 'SDK', 'default', 'RISC-V', 'CH32X035', 'NoneOS', 'CH32X033F8P.zip')
        zipfile.ZipFile(z).extractall(sdk)
    evt = a.evt or os.path.join(DEPS, 'ch32x035')
    if not os.path.isdir(evt):
        run(['git', 'clone', '--depth', '1', 'https://github.com/openwch/ch32x035.git', evt])
    cdc_src = os.path.join(evt, 'EVT', 'EXAM', 'USB', 'USBFS', 'DEVICE', 'SimulateCDC', 'User')
    cdc = os.path.join(DEPS, 'cdc')
    os.makedirs(cdc, exist_ok=True)
    for f in CDC_FILES:
        shutil.copy(os.path.join(cdc_src, f), cdc)

    os.makedirs(BUILD, exist_ok=True)
    inc = [os.path.join(sdk, d) for d in ('Core', 'Debug', 'Peripheral/inc')] + [cdc, HERE, os.path.join(HERE, '..', 'fmdprog')]
    incf = [f'-I{d}' for d in inc]
    srcs = (glob.glob(os.path.join(sdk, 'Core', '*.c')) + glob.glob(os.path.join(sdk, 'Debug', '*.c')) +
            glob.glob(os.path.join(sdk, 'Peripheral', 'src', '*.c')) +
            [os.path.join(cdc, f) for f in CDC_FILES if f.endswith('.c')] +
            [os.path.join(HERE, 'main.c'), os.path.join(HERE, 'cdc_bridge.c')])
    startup = glob.glob(os.path.join(sdk, 'Startup', '*.S'))
    objs = []
    for s in srcs + startup:
        o = os.path.join(BUILD, os.path.basename(s).rsplit('.', 1)[0] + '.o')
        extra = ['-x', 'assembler-with-cpp'] if s.endswith('.S') else []
        run([gcc] + CFLAGS + incf + extra + ['-c', s, '-o', o])
        objs.append(o)
    elf = os.path.join(BUILD, 'fmdprog.elf')
    run([gcc] + CFLAGS + ['-T', os.path.join(sdk, 'Ld', 'Link.ld'), '-nostartfiles', '-Wl,--gc-sections',
                          f'-Wl,-Map={os.path.join(BUILD, "fmdprog.map")}', '--specs=nano.specs', '--specs=nosys.specs',
                          '-o', elf] + objs)
    run([objcopy, '-O', 'ihex', elf, os.path.join(BUILD, 'fmdprog.hex')])
    run([objcopy, '-O', 'binary', elf, os.path.join(BUILD, 'fmdprog.bin')])
    print(run([size, elf]).strip())
    print('built', os.path.join(BUILD, 'fmdprog.hex'))


if __name__ == '__main__':
    main()
