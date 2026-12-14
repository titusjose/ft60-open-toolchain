/*
 * fmdprog_core.h: board-independent protocol engine of the open FMD programmer.
 * Used by the Arduino sketch (fmdprog.ino) and the CH32X033 USB firmware (../ch32x033/).
 *
 * The board file defines these before including this header:
 *   void hal_clk(int level);      drive ICSPCLK
 *   void hal_dat(int level);      drive ICSPDAT (output mode)
 *   void hal_dat_input(void);     ICSPDAT -> input (target drives it)
 *   void hal_dat_output(void);    ICSPDAT -> output
 *   int  hal_dat_read(void);      read ICSPDAT
 *   void hal_vdd(int on);         target power (switch + discharge)
 *   void hal_delay_us(uint32_t);  busy-wait microseconds
 *   void hal_delay_ms(uint32_t);  milliseconds (may service USB)
 *   void hal_irq_off(void);       enter a timing-critical section
 *   void hal_irq_on(void);
 *   void hal_reply(const char *s);  send one reply line (without newline)
 *
 * Script language: one line, steps separated by ';' (see docs/PROGRAMMER.md):
 *   P1/P0 power   U<us>  M<ms>   K<bits>,<hex> raw bits LSB first
 *   A<off_us>,<gap_us>,<hex16>    VDD off, wait, VDD on, wait, send 16-bit key; interrupts off
 *   X<op> implicit   W<op>,<hex> write   R<op> read   Q read word (0D,0C,05)   I<n> n x cmd 05
 *   T<us> half bit time   B<l|m> read bit order   ?  identify
 * Frames (from FMD's own FT60F01X driver): write = 5-bit op + 8 data bits (LSB first) + 1 clock
 * with DAT low; read = 5-bit op, then 9 clocks; the target drives LSB-first data, read while CLK is low.
 * Data only changes while CLK is low, so it's stable on both edges.
 */
#ifndef FMDPROG_CORE_H
#define FMDPROG_CORE_H

#include <stdint.h>
#include <stdio.h>
#include <ctype.h>

#define FMDPROG_VERSION "fmdprog 0.2"

static uint16_t fp_half_us = 5;
static uint8_t fp_read_lsb_first = 1;

static void fp_power(int on) {
  if (!on) {
    hal_dat_output();
    hal_dat(0);
    hal_clk(0);
  }
  hal_vdd(on);
}

static void fp_send_bits(uint32_t v, uint8_t n) {
  hal_dat_output();
  for (uint8_t i = 0; i < n; i++) {
    hal_dat((v >> i) & 1);            /* change data while CLK is low */
    hal_delay_us(fp_half_us);
    hal_clk(1);
    hal_delay_us(fp_half_us);
    hal_clk(0);
  }
}

/* Read 8 bits exactly like FMD's read routine (FMD-Link 0x080076A4): one rising edge first
 * (turnaround), then per bit: CLK low, sample, CLK high. Bit k is sampled after k+1 rising edges;
 * 9 rising edges in total, ending with CLK low. */
static uint8_t fp_recv_byte(void) {
  uint8_t v = 0;
  hal_clk(1);
  hal_delay_us(fp_half_us);
  for (uint8_t i = 0; i < 8; i++) {
    hal_clk(0);
    hal_delay_us(fp_half_us);
    uint8_t b = (uint8_t)(hal_dat_read() ? 1 : 0);
    if (fp_read_lsb_first) v |= (uint8_t)(b << i); else v = (uint8_t)((v << 1) | b);
    hal_clk(1);
    hal_delay_us(fp_half_us);
  }
  hal_clk(0);
  return v;
}

static void fp_op_implicit(uint8_t op) {
  hal_irq_off();
  fp_send_bits(op & 0x1F, 5);
  hal_irq_on();
}

static void fp_op_write(uint8_t op, uint8_t d) {
  hal_irq_off();
  fp_send_bits((uint32_t)(op & 0x1F) | ((uint32_t)d << 5), 14);   /* 14th bit = 0 */
  hal_irq_on();
}

static uint8_t fp_op_read(uint8_t op) {
  hal_irq_off();
  fp_send_bits(op & 0x1F, 5);
  hal_dat_input();
  uint8_t v = fp_recv_byte();
  hal_dat_output();
  hal_dat(0);
  hal_irq_on();
  return v;
}

static uint32_t fp_hex(const char **pp) {
  const char *p = *pp;
  uint32_t v = 0;
  while (isxdigit((unsigned char)*p)) {
    char c = *p++;
    v = v * 16 + (uint32_t)(isdigit((unsigned char)c) ? c - '0' : (toupper((unsigned char)c) - 'A' + 10));
  }
  *pp = p;
  return v;
}

static uint32_t fp_dec(const char **pp) {
  const char *p = *pp;
  uint32_t v = 0;
  while (isdigit((unsigned char)*p)) v = v * 10 + (uint32_t)(*p++ - '0');
  *pp = p;
  return v;
}

static void fp_skip_comma(const char **pp) {
  if (**pp == ',') (*pp)++;
}

static char fp_reply[700];

static void fp_append(size_t *r, const char *fmt, unsigned v) {
  if (*r < sizeof fp_reply - 8) *r += (size_t)snprintf(fp_reply + *r, sizeof fp_reply - *r, fmt, v);
}

/* Execute one script line; sends exactly one reply line ("OK ..." or "ERR ..."). */
static void fp_run(const char *p) {
  size_t r = (size_t)snprintf(fp_reply, sizeof fp_reply, "OK");
  while (*p) {
    char c = *p++;
    switch (c) {
      case 'P': fp_power(*p++ == '1'); break;
      case 'U': hal_delay_us(fp_dec(&p)); break;
      case 'M': hal_delay_ms(fp_dec(&p)); break;
      case 'K': {
        uint8_t n = (uint8_t)fp_dec(&p); fp_skip_comma(&p);
        uint32_t v = fp_hex(&p);
        hal_irq_off(); fp_send_bits(v, n); hal_irq_on();
        break;
      }
      case 'A': {                        /* atomic power glitch + entry key */
        uint32_t off_us = fp_dec(&p); fp_skip_comma(&p);
        uint32_t gap_us = fp_dec(&p); fp_skip_comma(&p);
        uint32_t key = fp_hex(&p);
        hal_irq_off();
        hal_dat_output(); hal_dat(0); hal_clk(0);
        hal_vdd(0); hal_delay_us(off_us);
        hal_vdd(1); hal_delay_us(gap_us);
        fp_send_bits(key, 16);
        hal_irq_on();
        break;
      }
      case 'X': fp_op_implicit((uint8_t)fp_hex(&p)); break;
      case 'W': { uint8_t op = (uint8_t)fp_hex(&p); fp_skip_comma(&p); fp_op_write(op, (uint8_t)fp_hex(&p)); break; }
      case 'R': fp_append(&r, " %02X", fp_op_read((uint8_t)fp_hex(&p))); break;
      case 'Q': {
        uint8_t hi = fp_op_read(0x0D) & 0x7F;
        uint8_t lo = fp_op_read(0x0C) & 0x7F;
        fp_op_implicit(0x05);
        fp_append(&r, " %04X", ((unsigned)hi << 7) | lo);
        break;
      }
      case 'I': { uint32_t n = fp_dec(&p); while (n--) fp_op_implicit(0x05); break; }
      case 'T': fp_half_us = (uint16_t)fp_dec(&p); break;
      case 'B': fp_read_lsb_first = (*p++ == 'l'); break;
      case '?': if (r < sizeof fp_reply - 20) r += (size_t)snprintf(fp_reply + r, sizeof fp_reply - r, " %s", FMDPROG_VERSION); break;
      case 'E': p++; break;              /* accepted for compatibility; waveform is edge-agnostic */
      case ';': case ' ': break;
      default: {
        char e[24];
        snprintf(e, sizeof e, "ERR bad step '%c'", c);
        hal_reply(e);
        return;
      }
    }
  }
  hal_reply(fp_reply);
}

/* Feed received bytes; runs a script at each end of line. */
static char fp_line[300];
static uint16_t fp_len;
static uint8_t fp_overflow;

static void fp_feed(uint8_t ch) {
  if (ch == '\n' || ch == '\r') {
    if (fp_overflow) hal_reply("ERR line too long");   /* never run a truncated script */
    else if (fp_len) { fp_line[fp_len] = 0; fp_run(fp_line); }
    fp_len = 0; fp_overflow = 0;
  } else if (fp_len < sizeof fp_line - 1) {
    fp_line[fp_len++] = (char)ch;
  } else {
    fp_overflow = 1;
  }
}

static void fp_init(void) {
  hal_clk(0);
  hal_dat_output();
  hal_dat(0);
  hal_vdd(0);
}

#endif
