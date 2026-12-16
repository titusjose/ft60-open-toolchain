"""FakeDap over stdin/stdout for the web test (web/dap_sim_test.mjs): one hex-encoded USB packet per line in,
one hex-encoded response per line out. Exit code / stderr come from the target model.
usage: python tests/prog_sim/fake_dap_server.py <vdd> <dat> <packet size> <packets in flight> [blank] [noexec]"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_prog
from fake_dap import FakeDap

vdd, dat, size, count = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
args = sys.argv[5:]
execute = 'noexec' not in args
sim = test_prog.Proc('pins', *[x for x in args if x != 'noexec'])
fake = FakeDap(sim, vdd=vdd, dat=dat, size=size, count=count, reset_od=dat == 'nreset', execute=execute)
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    fake.write(bytes.fromhex(line))
    print(fake.read().hex(), flush=True)
rc, err = sim.close()
sys.stderr.write(err)
sys.exit(rc)
