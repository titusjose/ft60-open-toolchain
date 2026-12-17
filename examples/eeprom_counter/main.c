/* EEPROM counter: counts how often the chip was powered up, in the data EEPROM, and shows it on an LED.
 * After each power-up the LED blinks (count mod 8) + 1 times, then stays on.
 * Wiring: LED + 1 k resistor from PA2 (pin 2) to GND.
 * The count is at EEPROM address 0x00; the programmer's "Read EEPROM" shows it. FMD's rules are followed:
 * wait ~100 ms after power-up before the first EEPROM access, and call eeprom_init() once (it uses 0xFF). */
#include <ft60f01x.h>
#include <eeprom.h>

#define LED       PA2
#define EE_COUNT  0x00

/* n Timer0 overflows of 16.384 ms each (polled) */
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
    uint8_t count, n;

    OSCCON = 0x71;              /* internal oscillator, 16 MHz */
    PORTA = 0x00;
    TRISA = 0xFB;               /* PA2 output */
    OPTION = 0x87;              /* Timer0 on the instruction clock, prescaler 1:256 */

    wait_ticks(8);              /* 131 ms: let the supply settle before using the EEPROM */
    eeprom_init();
    count = eeprom_read(EE_COUNT) + 1;      /* a new chip reads 0xFF, so the first count is 0 */
    eeprom_write(EE_COUNT, count);

    for (n = (count & 7) + 1; n; n--) {
        LED = 1;
        wait_ticks(12);
        LED = 0;
        wait_ticks(18);
    }
    LED = 1;
    for (;;)
        ;
}
