; uint8_t eeprom_read(uint8_t addr [W]) -> W        (datasheet 10.3; reads are invalid while WR=1)
        include "rt.inc"
        global  _eeprom_read
rt_eerd code
_eeprom_read:
        bsf     STATUS, 5
er_busy:
        btfsc   (EECON2 & 0x7F), 0
        goto    er_busy
        movwf   (EEADR & 0x7F)
        bsf     (EECON1 & 0x7F), 0      ; RD: EEDAT valid on the next instruction
        movf    (EEDAT & 0x7F), W
        bcf     STATUS, 5
        return
        end
