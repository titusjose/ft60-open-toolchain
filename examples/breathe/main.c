/* Breathe: an LED fades in and out smoothly (software PWM, about 1.3 s per breath).
 * Wiring: LED + 1 k resistor from PA2 (pin 2) to GND.
 * Each PWM period is 255 steps; the LED is on for the first `duty` steps. `duty` rises from 0 to 255 and back. */
#include <ft60f01x.h>

#define LED     PA2
#define REPEAT  3               /* PWM periods per brightness step: higher = slower breathing */

static void pwm_periods(uint8_t duty)
{
    uint8_t n = REPEAT, t;
    do {
        for (t = 0; t < 255; t++)
            LED = t < duty;
    } while (--n);
}

void main(void)
{
    uint8_t d;

    OSCCON = 0x71;              /* internal oscillator, 16 MHz */
    PORTA = 0x00;
    TRISA = 0xFB;               /* PA2 output */

    for (;;) {
        for (d = 0; d < 255; d++)
            pwm_periods(d);
        for (d = 255; d > 0; d--)
            pwm_periods(d);
    }
}
