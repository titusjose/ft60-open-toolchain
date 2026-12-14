; void eeprom_init(void): the mandatory EEPROM initialisation (datasheet 10, App Note "EEPROM
; precautions"): write 0xAA twice to an EEPROM byte the application never uses (here 0xFF).
; Call it once after power-up, ~100 ms after VDD rises (~40 ms if PWRT is enabled in UCFG0).
        include "rt.inc"
        global  _eeprom_init
        extern  _eeprom_write
rt_eeinit code
_eeprom_init:
        movlw   0xAA
        movwf   STK00
        movlw   0xFF
        call    _eeprom_write
        movlw   0xAA
        movwf   STK00
        movlw   0xFF
        goto    _eeprom_write
        end
