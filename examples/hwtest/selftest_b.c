/* Hardware test 3b: 32-bit arithmetic self-test on silicon (multiply, divide, modulo, shifts, signed
 * compares). Results go to EEPROM from 0xC2; 0xC0 = 0xA5 when done, 0xC1 = result length.
 * tests/hw/hwtest.py compares with tools/fmdsim.py running the same HEX. LED on = finished. */
#include "hw.h"

#define EE_BASE 0xC0

static volatile uint32_t a32 = 4000000000UL, b32 = 12345UL, c32 = 0x12345678UL;
static volatile int32_t sa32 = -1234567L, sb32 = 89;
static uint8_t ee_pos;

static void put32(uint32_t v)
{
    uint8_t i;
    for (i = 0; i < 4; i++) {
        eeprom_write(ee_pos++, (uint8_t)v);
        v >>= 8;
    }
}

void main(void)
{
    uint8_t c;

    hw_init();
    WAIT_BOOT();
    eeprom_init();
    eeprom_write(EE_BASE, 0x00);
    ee_pos = (uint8_t)(EE_BASE + 2);

    put32(a32 / b32); put32(a32 % b32); put32(a32 * b32);
    put32((uint32_t)(sa32 / sb32)); put32((uint32_t)(sa32 % sb32)); put32((uint32_t)(sa32 * sb32));
    put32(c32 >> 7); put32(c32 << 9); put32((uint32_t)(sa32 >> 5));
    put32(a32 + c32); put32(b32 - c32);

    c = 0;
    if (sa32 < sb32) c |= 0x01;
    if (a32 > b32) c |= 0x02;
    if ((int32_t)a32 < 0) c |= 0x04;     /* 4e9 as int32 is negative */
    if (b32 >= a32) c |= 0x08;           /* false */
    if (a32 != c32) c |= 0x10;
    eeprom_write(ee_pos++, c);

    eeprom_write((uint8_t)(EE_BASE + 1), (uint8_t)(ee_pos - EE_BASE - 2));
    eeprom_write(EE_BASE, 0xA5);
    PA2 = 1;
    for (;;)
        ;
}
