/* Sleep blink: the chip sleeps and the watchdog wakes it about once a second to toggle an LED.
 * Between wake-ups the CPU is stopped, so the current is tiny: the low-power way to blink.
 * Wiring: LED + 1 k resistor from PA2 (pin 2) to GND.
 * The watchdog is enabled by software (UCFG WDTE = 0 in the default configuration, WDTCON.SWDTEN = 1); its
 * prescaler WDTPS = 1010 divides the 32 kHz oscillator by 32768: ~1.02 s. */
#include <ft60f01x.h>

#define LED PA2

void main(void)
{
    OSCCON = 0x71;              /* internal oscillator, 16 MHz while awake */
    PORTA = 0x00;
    TRISA = 0xFB;               /* PA2 output; inputs must not float in sleep (PA3 needs a pull-up on the board) */
    OPTION = 0x87;              /* pull-ups off */

    WDTCON = (0x0A << 1) | 1;   /* WDTPS = 1010, SWDTEN = 1 */
    for (;;) {
        CLRWDT();
        SLEEP();
        NOP();
        LED = !LED;
    }
}
