/* Hardware test 3c: compiler self-test on silicon, control flow: switch jump table, const tables,
 * generic pointers (RAM and code space), function pointers, Timer0 interrupt. Results go to EEPROM
 * from 0xA2; 0xA0 = 0xA5 when done, 0xA1 = result length. tests/hw/hwtest.py runs the same HEX in tools/fmdsim.py
 * and compares byte by byte. LED on = finished. */
#include "hw.h"

#define EE_BASE 0xA0

static volatile uint8_t n_in = 20;      /* loop bounds read at run time */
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

static uint8_t sw(uint8_t i)
{
    switch (i) {
    case 0: return 3;
    case 1: return 14;
    case 2: return 15;
    case 3: return 92;
    case 4: return 65;
    case 5: return 35;
    case 6: return 89;
    case 7: return 79;
    case 8: return 32;
    case 9: return 38;
    case 10: return 46;
    case 11: return 26;
    case 12: return 43;
    case 13: return 38;
    default: return 1;
    }
}

static const uint8_t tab[24] = {
    2, 7, 1, 8, 2, 8, 1, 8, 2, 8, 4, 5, 9, 0, 4, 5, 2, 3, 5, 3, 6, 0, 2, 8
};
static uint8_t ram_arr[6] = {10, 20, 30, 40, 50, 60};

static uint8_t sum_gp(const uint8_t *p, uint8_t n)   /* generic pointer: RAM or code space */
{
    uint8_t s = 0;
    while (n--)
        s += *p++;
    return s;
}

/* Function pointers: SDCC's pic14 port can't pass arguments through them, so they use globals. */
static uint8_t fa, fb;
static uint8_t f_add(void) { return fa + fb; }
static uint8_t f_sub(void) { return fa - fb; }
static uint8_t f_xor(void) { return fa ^ fb; }

void main(void)
{
    uint8_t i, c;
    uint16_t s16;
    uint8_t (*fn)(void);

    hw_init();
    WAIT_BOOT();
    eeprom_init();
    eeprom_write(EE_BASE, 0x00);
    ee_pos = (uint8_t)(EE_BASE + 2);

    T0IE = 1;                   /* Timer0 interrupt runs during the whole test */
    GIE = 1;

    s16 = 0;
    for (i = 0; i < n_in; i++)
        s16 = s16 * 3 + sw(i);
    put16(s16);

    put8(sum_gp(tab, sizeof tab));
    put8(sum_gp(ram_arr, sizeof ram_arr));
    c = 0;
    for (i = 0; i < 24; i++)
        c = (uint8_t)(c * 5 + tab[(uint8_t)(i * 7) % 24]);
    put8(c);

    c = 100;
    for (i = 0; i < 9; i++) {
        fn = (i % 3 == 0) ? f_add : (i % 3 == 1) ? f_sub : f_xor;
        fa = c;
        fb = (uint8_t)(i * 11 + 3);
        c = fn();
    }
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
