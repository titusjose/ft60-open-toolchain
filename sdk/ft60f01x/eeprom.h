/* Data EEPROM (256 bytes) for FT60F01X. Implemented in sdk/ft60f01x/rt/ee*.asm.
 *
 * Required by FMD (datasheet Rev1.19 sec. 10, MCU Application Note "EEPROM precautions"):
 *   1. wait ~100 ms after power-up before touching the EEPROM (~40 ms if PWRT is enabled), then
 *   2. call eeprom_init() once: it writes 0xAA twice to EEPROM address 0xFF, which the application
 *      must then never use (EEPROM_INIT_ADDR).
 * eeprom_write() blocks for the ~2 ms programming time with interrupts disabled (GIE is restored
 * if it was set) and clears the watchdog while waiting.
 */
#ifndef __FT60F01X_EEPROM_H__
#define __FT60F01X_EEPROM_H__
#include <stdint.h>

#define EEPROM_SIZE      256
#define EEPROM_INIT_ADDR 0xFF

void    eeprom_init(void);
uint8_t eeprom_read(uint8_t addr);
void    eeprom_write(uint8_t addr, uint8_t value);

#endif
