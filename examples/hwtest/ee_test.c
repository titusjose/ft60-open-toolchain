/* Hardware test 1: data EEPROM write, read and retention across power cycles.
 * Every power-up increments the boot counter at 0x00. On the first run (magic 0x5A missing at 0x01)
 * it writes a 32-byte pattern i*37+11 to 0x10-0x2F. 0x02 = 0xC3 when the run finished.
 * LED: blinks (boot count mod 8) + 1 times, then stays on. */
#include "hw.h"

#define EE_COUNT 0x00
#define EE_MAGIC 0x01
#define EE_DONE  0x02
#define EE_PAT   0x10

void main(void)
{
    uint8_t i, n;

    hw_init();
    WAIT_BOOT();
    eeprom_init();

    eeprom_write(EE_DONE, 0x00);
    n = eeprom_read(EE_COUNT) + 1;
    eeprom_write(EE_COUNT, n);
    if (eeprom_read(EE_MAGIC) != 0x5A) {
        for (i = 0; i < 32; i++)
            eeprom_write(EE_PAT + i, (uint8_t)(i * 37 + 11));
        eeprom_write(EE_MAGIC, 0x5A);
    }
    eeprom_write(EE_DONE, 0xC3);

    for (i = (n & 7) + 1; i; i--) {
        PA2 = 1;
        wait_ticks(8);
        PA2 = 0;
        wait_ticks(16);
    }
    PA2 = 1;
    for (;;)
        ;
}
