"""fmdpasses: run the whole-program passes (peephole, initgen, overlay, bankopt) in one Python process.

Same effect as running each script on its own, as scripts/ft60cc.sh did, but Python starts once: where
starting Python is slow (the browser dev environment's emulated Linux: ~3 s per start) this saves most of a build.

usage: python fmdpasses.py BUILD_DIR SDK_DIR file.asm [...] [--stats]
  writes BUILD_DIR/fmd_init.inc and BUILD_DIR/fmd_ovl.asm, rewrites the .asm files in place (and bankopt's
  output includes fmd_ovl.asm). Prints the path of fmd_ovl.asm on stdout.
"""
import os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import peephole, initgen, overlay, bankopt  # noqa: E402


def call(fn, argv):
    old = sys.argv
    sys.argv = argv
    try:
        fn()
    except SystemExit as e:
        if e.code not in (None, 0):
            raise
    finally:
        sys.argv = old


def main():
    stats = ['--stats'] if '--stats' in sys.argv else []
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    build, sdk, asms = args[0], args[1], args[2:]
    ovl = os.path.join(build, 'fmd_ovl.asm')
    call(peephole.main, ['peephole.py', *asms, *stats])
    call(initgen.main, ['initgen.py', os.path.join(build, 'fmd_init.inc'), *asms, *stats])
    call(overlay.run_cli, ['overlay.py', ovl, *asms, '--rt', os.path.join(sdk, 'rt'), *stats])
    header = os.path.join(sdk, os.path.basename(sdk) + '.h')
    for a in asms + [ovl]:
        call(bankopt.main, ['bankopt.py', a, '--header', header, *stats])
    print(ovl)


if __name__ == '__main__':
    main()
