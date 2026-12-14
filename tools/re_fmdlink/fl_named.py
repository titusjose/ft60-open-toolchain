import sys, fl
fl.NAMES.update({0x08008644: 'send_bits(v,n)', 0x0800A850: 'send_cmd5(op)', 0x0800A7D8: 'wr_msb(d)[cmd09]',
    0x0800A810: 'wr_lsb(d)[cmd08]', 0x08008914: 'set_mode(d)[cmd0A]', 0x0800897C: 'reset_addr[m50,c04,m57]',
    0x080037B8: 'cmd05_inc?', 0x080076A4: 'read_msb[cmd0D]', 0x08007824: 'read_lsb[cmd0C]', 0x08008ACC: 'delay_us',
    0x08008B6C: 'delay_ms', 0x08006464: 'vdd_off', 0x0800648C: 'vdd_on', 0x08004E1C: 'send_key16',
    0x08008580: 'dat_out', 0x08008564: 'dat_in', 0x0800B140: 'nop_delay', 0x0800B130: 'delay_x'})
for a in sys.argv[1:]:
    print(f'===================== {a}')
    fl.func(int(a, 16), 160)
