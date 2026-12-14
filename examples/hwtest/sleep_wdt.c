/* Hardware test 2: SLEEP + watchdog wake-up.
 * WDT enabled by software (UCFG WDTE = 0, WDTCON.SWDTEN = 1), WDTPS = 1010 (1:32768 of the 32 kHz
 * LFINTOSC: ~1.02 s). Each wake toggles the LED and stores the wake count (0x40) and the STATUS bits
 * /TO, /PD seen right after the wake (0x41; PIC semantics predict 0x00 = WDT wake from sleep).
 * 0x42 = 0xC3 once the first wake was recorded. */
#include "hw.h"

#define EE_WAKES  0x40
#define EE_STATUS 0x41
#define EE_DONE   0x42

void main(void)
{
    uint8_t n = 0, st;

    hw_init();
    WAIT_BOOT();
    eeprom_init();
    eeprom_write(EE_WAKES, 0);
    eeprom_write(EE_STATUS, 0xEE);
    eeprom_write(EE_DONE, 0x00);

    WDTCON = (0x0A << 1) | 1;   /* WDTPS = 1010, SWDTEN = 1 */
    for (;;) {
        CLRWDT();
        SLEEP();
        NOP();
        st = STATUS;
        n++;
        PA2 = !PA2;
        eeprom_write(EE_WAKES, n);
        eeprom_write(EE_STATUS, st & 0x18);
        if (n == 1)
            eeprom_write(EE_DONE, 0xC3);
    }
}
