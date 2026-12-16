/*
 * target_sim: runs the programmer's protocol engine (programmer/firmware/fmdprog/fmdprog_core.h)
 * against a pin-level model of an FT60F01X in ICSP mode. Reads script lines on stdin and writes
 * replies on stdout, like the real board, so tools/fmdprog.py can drive it unchanged.
 *
 * Target model (semantics from FMD's own driver, docs/PROGRAMMER.md):
 *  - enters programming mode if the 16-bit key 0x1CA3 arrives (LSB first, sampled on CLK rising
 *    edges) within 100 us of simulated time after VDD comes back on;
 *  - frames: 5-bit op; ops 08/09/0A take 8 data bits + 1 dummy (must be 0); ops 0C/0D are reads:
 *    the target drives bit k after rising edge k+1 of the 9 clocks that follow the op;
 *  - modes: (op << 4) | area, op 2 read / 3 write-erase; area 0 = flash, 1 = 0x2000 (UCFG), 5 = 0x2010
 *    (calibration, must never be erased/written), 6/9/2/A = 0x2020/0x2030/0x2040/0x2050; the counter
 *    (04 reset, 05 inc) is an offset in the area selected by the mode; 02 erase, 01 latch, 06 program,
 *    07 end; mode 0x24 = program/erase preparation; 0x3F (chip erase) is flagged as an error.
 * Violations (bad dummy bit, op outside programming mode, ...) go to stderr and make the exit code 1.
 * The simulated mode/timing details are our model of FMD's protocol, not a guarantee about silicon.
 */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static uint64_t now_us;
/* how long after VDD on the first key edge may come: 100 us by default (strict); "keywin=<us>" changes it.
 * On silicon a 5 ms gap still entered programming mode (docs/PROGRAMMER.md status). */
static uint64_t key_window = 100;
static int errors;
#define ERR(...) do { fprintf(stderr, "target_sim: " __VA_ARGS__); fputc('\n', stderr); errors++; } while (0)

/* ---------------- target model ---------------- */
static uint16_t flash[0x400];
static uint16_t cfg[0x60];
static uint8_t eeprom[256], ee_rd;   /* data EEPROM: ee[i] = i*7+1 at start */
static int vdd, prog_mode;
static uint64_t vdd_on_at;
static uint32_t key_bits, key_n;
static int host_dat = 0, host_dat_out = 1, tgt_dat = 0, clk = 0;
static int pin_mode;             /* "pins" mode: a released DAT line is pulled high (open-drain wiring) */
static uint8_t mode;
static uint32_t addr;
static uint16_t latch_lo, latch_hi, wbuf;
static int programming;
/* frame decoder */
static uint32_t f_bits, f_n, f_op = 0xFF, f_need;
static int f_read_clk;           /* >0 while the target drives a read byte */
static uint8_t f_read_val;

/* Areas (FMD driver 0x0800DC7E): mode = (op << 4) | area; op 2 = read, 3 = write/erase-enable.
 * The address counter is an offset inside the area selected by the mode at the time of access. */
static int area_base(uint8_t m, uint32_t *len) {
  switch (m & 0x0F) {
    case 0x0: *len = 0x400; return 0x0000;
    case 0x1: *len = 0x10; return 0x2000;
    case 0x5: *len = 0x10; return 0x2010;
    case 0x6: *len = 0x10; return 0x2020;
    case 0x9: *len = 0x10; return 0x2030;
    case 0x2: *len = 0x10; return 0x2040;
    case 0xA: *len = 0x10; return 0x2050;
  }
  *len = 0; return -1;
}

static uint16_t *word_at(uint32_t a) {
  if (a < 0x400) return &flash[a];
  if (a >= 0x2000 && a < 0x2060) return &cfg[a - 0x2000];
  return NULL;
}

static uint16_t *cur_word(void) {
  uint32_t len; int base = area_base(mode, &len);
  if (base < 0 || addr >= len) return NULL;
  return word_at((uint32_t)base + addr);
}

static void exec_implicit(uint8_t op) {
  switch (op) {
    case 0x04: addr = 0; break;
    case 0x05: addr++; break;
    case 0x01:
      if (mode == 0x23) { ee_rd = eeprom[latch_hi & 0xFF]; break; }   /* EEPROM read: 09 = address */
      wbuf = (uint16_t)(((latch_hi & 0x7F) << 7) | (latch_lo & 0x7F)); break;
    case 0x02: {
      uint32_t len; int base = area_base(mode, &len);
      if (mode == 0x3F) { ERR("chip erase (0x3F) used: would destroy factory calibration"); break; }
      if ((mode >> 4) != 3 || base < 0) { ERR("erase in non-write mode %02X", mode); break; }
      if (base == 0x2010) { ERR("erase of calibration area 0x2010"); break; }
      for (uint32_t i = 0; i < len; i++) *word_at((uint32_t)base + i) = 0x3FFF;
      break;
    }
    case 0x06:
      programming = 1;
      if (mode == 0x24) break;                          /* program/erase preparation */
      if ((mode >> 4) == 3) {
        uint16_t *w = cur_word();
        if (!w) { ERR("program outside area (mode %02X addr %u)", mode, addr); break; }
        if ((mode & 0x0F) == 0x5) { ERR("write to calibration area"); break; }
        if (*w != 0x3FFF) ERR("program over non-erased word (mode %02X addr %u)", mode, addr);
        *w &= wbuf;                                     /* flash bits only go 1 -> 0 */
      }
      break;
    case 0x07: programming = 0; break;
    default: ERR("unknown implicit op %02X", op);
  }
}

static void exec_write(uint8_t op, uint8_t d) {
  if (op == 0x08) latch_lo = d;
  else if (op == 0x09) latch_hi = d;
  else if (op == 0x0A) mode = d;
}

static uint8_t read_value(uint8_t op) {
  if (mode == 0x23) return op == 0x0C ? ee_rd : 0xFF;
  uint16_t *w = ((mode >> 4) == 2) ? cur_word() : NULL;
  uint16_t v = w ? *w : 0x3FFF;
  return (uint8_t)(op == 0x0D ? (v >> 7) & 0x7F : v & 0x7F);
}

static void tgt_rising_edge(void) {
  if (!vdd) return;
  int d = host_dat_out ? host_dat : 1;          /* pins mode: released = pulled up */
  if (!host_dat_out && !pin_mode && !f_read_clk) d = -1;
  if (!prog_mode) {
    if (d < 0) return;
    if (key_n == 0 && now_us - vdd_on_at > key_window) return;  /* too late: chip already booting */
    key_bits |= (uint32_t)(d & 1) << key_n;
    if (++key_n == 16) {
      if (key_bits == 0x1CA3) prog_mode = 1;
      else ERR("bad entry key %04X", key_bits);
      key_n = 0; key_bits = 0;
    }
    return;
  }
  if (f_read_clk) {                                  /* target drives read data */
    int k = f_read_clk - 1;                          /* rising edge k+1 -> bit k */
    if (k < 8) tgt_dat = (f_read_val >> k) & 1;
    if (++f_read_clk > 9) { f_read_clk = 0; f_op = 0xFF; f_n = 0; f_bits = 0; }
    return;
  }
  if (d < 0) { ERR("clock while nobody drives DAT (op %02X)", f_op); return; }
  f_bits |= (uint32_t)(d & 1) << f_n;
  f_n++;
  if (f_n == 5) {
    f_op = f_bits & 0x1F;
    if (f_op == 0x0C || f_op == 0x0D) {
      f_read_val = read_value((uint8_t)f_op);
      f_read_clk = 1;
    } else if (f_op == 0x08 || f_op == 0x09 || f_op == 0x0A) {
      f_need = 14;
    } else {
      exec_implicit((uint8_t)f_op);
      f_n = 0; f_bits = 0; f_op = 0xFF;
    }
  } else if (f_n == 14 && f_need == 14) {
    if (f_bits >> 13) ERR("dummy bit after write op %02X is 1", f_op);
    exec_write((uint8_t)f_op, (uint8_t)(f_bits >> 5));
    f_n = 0; f_bits = 0; f_op = 0xFF; f_need = 0;
  }
}

/* ---------------- HAL for the protocol engine ---------------- */
static void hal_clk(int l) {
  if (l && !clk) { clk = 1; tgt_rising_edge(); }
  clk = l ? 1 : 0;
}
static void hal_dat(int l) { host_dat = l ? 1 : 0; }
static void hal_dat_input(void) { host_dat_out = 0; }
static void hal_dat_output(void) { host_dat_out = 1; }
static int hal_dat_read(void) {
  if (host_dat_out) ERR("host reads DAT while driving it");
  return f_read_clk ? tgt_dat : 1;                    /* idle line: pulled high */
}
static void hal_vdd(int on) {
  if (on && !vdd) { vdd_on_at = now_us; key_n = 0; key_bits = 0; }
  if (!on) { prog_mode = 0; f_n = 0; f_bits = 0; f_read_clk = 0; }
  vdd = on ? 1 : 0;
}
static void hal_delay_us(uint32_t n) { now_us += n; }
static void hal_delay_ms(uint32_t n) { now_us += (uint64_t)n * 1000; }
static void hal_irq_off(void) {}
static void hal_irq_on(void) {}
static void hal_reply(const char *s) { printf("%s\n", s); fflush(stdout); }

#include "fmdprog_core.h"
#include <stdlib.h>

/* "pins" mode (tests/prog_sim/fake_dap.py): each stdin line is a list of pin operations, 1 us each:
 *   c/C clock low/high   d/D host drives DAT low/high   z host releases DAT   v/V VDD off/on
 *   r sample the DAT line   w<us>, wait
 * The reply line holds the sampled bits ("." if none). Back-powering (CLK or DAT driven high while
 * VDD is off) is reported as a protocol error. */
static int line_level(void) {
  int t = f_read_clk ? tgt_dat : vdd;               /* target drives during reads, else the 10 k pull-up to pin 1 */
  if (!host_dat_out) return t;
  if (f_read_clk && host_dat != t) ERR("DAT contention: host drives %d while target drives %d", host_dat, t);
  return host_dat;
}

static void pins_line(const char *p) {
  static char out[8192];
  size_t n = 0;
  while (*p) {
    char c = *p++;
    switch (c) {
      case 'c': hal_clk(0); break;
      case 'C': hal_clk(1); break;
      case 'd': host_dat_out = 1; host_dat = 0; break;
      case 'D': host_dat_out = 1; host_dat = 1; break;
      case 'z': host_dat_out = 0; break;
      case 'v': hal_vdd(0); break;
      case 'V': hal_vdd(1); break;
      case 'r': if (n < sizeof out - 1) out[n++] = (char)('0' + line_level()); break;
      case 'w': { char *e; now_us += strtoul(p, &e, 10); p = e; if (*p == ',') p++; continue; }
      default: continue;
    }
    now_us++;
    if (!vdd && (clk || (host_dat_out && host_dat))) ERR("pin driven high while VDD is off (back-powering)");
  }
  out[n] = 0;
  printf("%s\n", n ? out : ".");
  fflush(stdout);
}

int main(int argc, char **argv) {
  /* preload: flash[i] = test pattern unless "blank" given; config UCFG0..2 = 0x60 0x01 0x00 */
  int blank = 0;
  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "blank") == 0) blank = 1;
    if (strcmp(argv[i], "pins") == 0) pin_mode = 1;
    if (strncmp(argv[i], "keywin=", 7) == 0) key_window = strtoull(argv[i] + 7, NULL, 10);
  }
  for (int i = 0; i < 0x400; i++) flash[i] = blank ? 0x3FFF : (uint16_t)((i * 0x1235 + 0x0101) & 0x3FFF);
  for (int i = 0; i < 0x60; i++) cfg[i] = 0x3FFF;
  cfg[0] = 0x0FD6; cfg[1] = 0x00FB; cfg[2] = 0x05F3; cfg[3] = 0x05FF;           /* as FMD IDE wrote them */
  for (int i = 0; i < 16; i++) cfg[0x10 + i] = (uint16_t)(0x1100 + i * 0x0111) & 0x3FFF;  /* "calibration" */
  cfg[0x16] = 0x0101;
  for (int i = 0; i < 256; i++) eeprom[i] = (uint8_t)(i * 7 + 1);
  if (pin_mode) {
    static char line[1 << 16];
    host_dat_out = 0;                                 /* probe pins are high-Z before DAP_Connect */
    while (fgets(line, sizeof line, stdin)) pins_line(line);
  } else {
    fp_init();
    hal_reply(FMDPROG_VERSION " ready");
    int c;
    while ((c = getchar()) != EOF) fp_feed((uint8_t)c);
  }
  for (int i = 0; i < 16; i++)
    if (cfg[0x10 + i] != (i == 6 ? 0x0101 : ((0x1100 + i * 0x0111) & 0x3FFF))) ERR("calibration word 0x%04X changed", 0x2010 + i);
  if (errors) fprintf(stderr, "target_sim: %d protocol errors\n", errors);
  return errors ? 1 : 0;
}
