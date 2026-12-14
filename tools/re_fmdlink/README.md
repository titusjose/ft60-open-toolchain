Reverse-engineering scripts for FMD's programmer (needs `pip install capstone`).

* `base_solve5.py`: finds which firmware the per-chip driver (`Update/DCData/<chip>.bin`) links to:
  `AppUpdateFMD3in1.bin` at offset +0x9800 (358/582 BL targets land on prologues).
* `fl.py`: Thumb disassembler for firmware @0x08002800 + driver @0x0800C000 (`python fl.py <addr> [n]`).
* `fl_named.py`: same, with the ICSP helpers named (send_bits, send_cmd5, set_mode, read_msb, ...).
* `trace.py`: one line per driver function listing its protocol calls with constant arguments.
Results are written up in docs/PROGRAMMER.md.
