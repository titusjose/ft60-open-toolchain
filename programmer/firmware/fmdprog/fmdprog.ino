/*
 * fmdprog for Arduino Nano / Uno (ATmega328P, 5 V). Secondary board: the main design is the
 * CH32X033 USB board (../ch32x033). Protocol engine: fmdprog_core.h (shared). Serial 115200 8N1.
 *
 * Wiring (FT60F011A-RB: ICSPCLK = PA0, ICSPDAT = PA1, datasheet Rev1.19 sec. 1.3):
 *   D2 -> PA0/ICSPCLK      D3 <-> PA1/ICSPDAT (1 k series)      D4 -> target VDD      GND -> VSS
 * D4 powers the bare chip directly (a few mA); keep target decoupling <= 100 nF so the 10 us
 * power glitch of the entry sequence actually reaches 0 V.
 */
#define PIN_CLK 2
#define PIN_DAT 3
#define PIN_VDD 4

static void hal_clk(int l) { digitalWrite(PIN_CLK, l ? HIGH : LOW); }
static void hal_dat(int l) { digitalWrite(PIN_DAT, l ? HIGH : LOW); }
static void hal_dat_input(void) { pinMode(PIN_DAT, INPUT); }
static void hal_dat_output(void) { pinMode(PIN_DAT, OUTPUT); }
static int hal_dat_read(void) { return digitalRead(PIN_DAT); }
static void hal_vdd(int on) { digitalWrite(PIN_VDD, on ? HIGH : LOW); }
static void hal_delay_us(uint32_t n) { while (n > 16000) { delayMicroseconds(16000); n -= 16000; } delayMicroseconds((unsigned)n); }
static void hal_delay_ms(uint32_t n) { delay(n); }
static void hal_irq_off(void) { noInterrupts(); }
static void hal_irq_on(void) { interrupts(); }
static void hal_reply(const char *s) { Serial.println(s); }

#include "fmdprog_core.h"

void setup() {
  pinMode(PIN_CLK, OUTPUT);
  pinMode(PIN_DAT, OUTPUT);
  pinMode(PIN_VDD, OUTPUT);
  fp_init();
  Serial.begin(115200);
  Serial.println(FMDPROG_VERSION " ready");
}

void loop() {
  while (Serial.available()) fp_feed((uint8_t)Serial.read());
}
