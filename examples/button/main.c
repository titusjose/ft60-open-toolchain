/* Button: each press of a push button toggles an LED.
 * Wiring: LED + 1 k resistor from PA2 (pin 2) to GND; push button from PA5 (pin 6) to GND.
 * PA5 uses the chip's internal pull-up (WPUA5 with OPTION /PAPU = 0), so no resistor is needed for the button.
 * The press is debounced in software: the input must stay low for ~20 ms. */
#include <ft60f01x.h>

#define LED     PA2
#define BUTTON  PA5             /* 0 = pressed */

/* ~1 ms at 16 MHz (4 MHz instruction rate) */
static void delay_ms(uint8_t ms)
{
    uint8_t i;
    while (ms--)
        for (i = 0; i != 199; i++)    /* (!= rather than <: SDCC warns about "< 199" here) */
            ;
}

void main(void)
{
    OSCCON = 0x71;              /* internal oscillator, 16 MHz */
    PORTA = 0x00;
    TRISA = 0xFB;               /* PA2 output, the rest inputs */
    WPUA = 0x20;                /* pull-up on PA5 */
    OPTION = 0x07;              /* /PAPU = 0: pull-ups enabled */

    for (;;) {
        if (!BUTTON) {
            delay_ms(20);       /* still pressed after 20 ms: a real press */
            if (!BUTTON) {
                LED = !LED;
                while (!BUTTON) /* wait for the release */
                    ;
                delay_ms(20);
            }
        }
    }
}
