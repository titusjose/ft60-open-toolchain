/* Blink PA2 on an FT60F01X, with a Timer0 interrupt counter. Built with the open toolchain. */
#include <ft60f01x.h>

static volatile uint8_t ticks;

void isr(void) __interrupt(0)
{
    if (T0IF) {
        T0IF = 0;
        ticks++;
    }
}

static void delay(uint16_t n)
{
    while (n--)
        NOP();
}

void main(void)
{
    OSCCON = 0x71;      /* internal oscillator */
    TRISA = 0x00;       /* PORTA all outputs */
    PORTA = 0x00;
    OPTION = 0x07;      /* Timer0 prescaler */
    T0IE = 1;
    GIE = 1;

    for (;;) {
        PA2 = !PA2;
        delay(5000u + ticks);
    }
}
