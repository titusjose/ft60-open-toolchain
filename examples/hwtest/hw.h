/* Shared helpers for the on-chip hardware tests (examples/hwtest, driven by tests/hw/hwtest.py).
 * Results go to the data EEPROM; the programmer reads them back with `fmdprog.py eeread`.
 * PA0/PA1 (ICSPCLK/ICSPDAT) stay inputs: the programmer holds them low while it powers the chip.
 * EEPROM map: 0x00-0x2F ee_test, 0x40-0x4F sleep_wdt, 0x80-0x9F selftest_a, 0xA0-0xBF selftest_c, 0xC0-0xFE selftest_b,
 * 0xFF reserved (eeprom_init). */
#include <ft60f01x.h>
#include <eeprom.h>
#include <stdint.h>

static void hw_init(void)
{
    OSCCON = 0x71;      /* 16 MHz internal */
    PORTA = 0x00;
    TRISA = 0x3B;       /* only PA2 (LED) is an output */
    OPTION = 0x87;      /* pull-ups off, Timer0 on the instruction clock, prescaler 1:256 */
}

/* n Timer0 overflows of 16.384 ms each (polled, no interrupt needed) */
static void wait_ticks(uint8_t n)
{
    TMR0 = 0;
    T0IF = 0;
    while (n) {
        if (T0IF) {
            T0IF = 0;
            n--;
        }
    }
}

/* FMD rule: wait ~100 ms after power-up before touching the EEPROM. This also keeps the 20 ms the
 * programmer powers the chip before entering programming mode free of EEPROM writes. */
#define WAIT_BOOT() wait_ticks(8)      /* 131 ms */
