/* Blink PA2 at ~1 Hz on an FT60F01X, timed by the Timer0 interrupt. Built with the open toolchain.
 * 16 MHz internal oscillator, 4 clocks per instruction -> 4 MHz instruction rate. Timer0 with the
 * 1:256 prescaler overflows every 256 * 256 = 65536 cycles = 16.384 ms; 31 overflows = 508 ms. */
#include <ft60f01x.h>

#define TICKS_PER_HALF_PERIOD 31

static volatile uint8_t ticks;

void isr(void) __interrupt(0)
{
    if (T0IF) {
        T0IF = 0;
        ticks++;
    }
}

void main(void)
{
    uint8_t start;

    OSCCON = 0x71;      /* internal oscillator, IRCF = 111: 16 MHz */
    TRISA = 0x00;       /* PORTA all outputs */
    PORTA = 0x00;
    OPTION = 0x07;      /* Timer0 on the instruction clock, prescaler 1:256 */
    T0IE = 1;
    GIE = 1;

    for (;;) {
        PA2 = !PA2;
        start = ticks;
        while ((uint8_t)(ticks - start) < TICKS_PER_HALF_PERIOD)
            ;
    }
}
