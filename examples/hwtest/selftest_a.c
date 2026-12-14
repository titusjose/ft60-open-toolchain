/* Hardware test 3a: compiler/runtime self-test on silicon, 8/16-bit arithmetic: multiply, divide,
 * modulo, shifts, signed compares, with the Timer0 interrupt running. Results go to EEPROM from 0x82;
 * 0x80 = 0xA5 when done, 0x81 = result length. tests/hw/hwtest.py runs the same HEX in tools/fmdsim.py
 * and compares byte by byte. LED on = finished. */
#include "hw.h"

#define EE_BASE 0x80

static volatile uint8_t a8 = 200, b8 = 7;
static volatile int8_t sa8 = -100;
static volatile uint16_t a16 = 50000, b16 = 123;
static volatile int16_t sa16 = -30000, sb16 = 77;
static volatile uint8_t ticks;
static uint8_t ee_pos;

void isr(void) __interrupt(0)
{
    if (T0IF) {
        T0IF = 0;
        ticks++;
    }
}

static void put8(uint8_t v)
{
    eeprom_write(ee_pos++, v);
}

static void put16(uint16_t v)
{
    put8((uint8_t)v);
    put8((uint8_t)(v >> 8));
}

void main(void)
{
    uint8_t c;

    hw_init();
    WAIT_BOOT();
    eeprom_init();
    eeprom_write(EE_BASE, 0x00);
    ee_pos = (uint8_t)(EE_BASE + 2);

    T0IE = 1;                   /* Timer0 interrupt runs during the whole test */
    GIE = 1;

    put8((uint8_t)(a8 * b8)); put8(a8 / b8); put8(a8 % b8);
    put8((uint8_t)(sa8 / (int8_t)b8)); put8((uint8_t)(sa8 % (int8_t)b8)); put8((uint8_t)(sa8 >> 2));
    put8((uint8_t)(a8 << 3)); put8((uint8_t)(sa8 * (int8_t)b8));

    put16(a16 * b16); put16(a16 / b16); put16(a16 % b16);
    put16((uint16_t)(sa16 / sb16)); put16((uint16_t)(sa16 % sb16));
    put16((uint16_t)(sa16 * sb16)); put16((uint16_t)(sa16 >> 3)); put16(a16 << 5);

    c = 0;
    if (sa16 < -29999) c |= 0x01;
    if (a16 > b16) c |= 0x02;
    if (sa8 < (int8_t)b8) c |= 0x04;
    if (a8 > b8) c |= 0x08;
    if (sa16 > sb16) c |= 0x10;          /* false */
    if ((int16_t)a16 < 0) c |= 0x20;     /* 50000 as int16 is negative */
    if (b8 >= a8) c |= 0x40;             /* false */
    if (a16 != b16) c |= 0x80;
    put8(c);

    while (ticks < 2)           /* the Timer0 interrupt keeps firing (hangs = no 0xA5 marker) */
        ;
    put8(0x11);

    GIE = 0;
    eeprom_write((uint8_t)(EE_BASE + 1), (uint8_t)(ee_pos - EE_BASE - 2));
    eeprom_write(EE_BASE, 0xA5);
    PA2 = 1;
    for (;;)
        ;
}
