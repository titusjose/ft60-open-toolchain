/* Chaser: three LEDs light one after another (a "running light").
 * Wiring: an LED + 1 k resistor from each of PA2 (pin 2), PA4 (pin 7) and PA5 (pin 6) to GND.
 * PA4 is an I/O pin with the default configuration (UCFG0 FOSC0 = 0: no clock output on PA4).
 * Timing comes from Timer0 (polled): 16.384 ms per overflow at 16 MHz with the 1:256 prescaler. */
#include <ft60f01x.h>

#define STEP_TICKS 12           /* 12 x 16.384 ms = ~200 ms per LED */

static const uint8_t pattern[] = { 0x04, 0x10, 0x20, 0x10 };   /* PA2, PA4, PA5, PA4 */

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

void main(void)
{
    uint8_t i = 0;

    OSCCON = 0x71;              /* internal oscillator, 16 MHz */
    PORTA = 0x00;
    TRISA = 0xCB;               /* PA2, PA4, PA5 outputs */
    OPTION = 0x87;              /* pull-ups off, Timer0 on the instruction clock, prescaler 1:256 */

    for (;;) {
        PORTA = pattern[i];
        i = (i + 1) & 3;
        wait_ticks(STEP_TICKS);
    }
}
