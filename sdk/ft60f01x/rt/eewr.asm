; void eeprom_write(uint8_t addr [W], uint8_t value [STK00])
; Datasheet Rev1.19 10.1 / App Note "EEPROM precautions": GIE off (and verified off), EEADR, EEDAT,
; WREN3|WREN2|WREN1 (EECON1 |= 0x34), WR=1 (EECON2.0), wait for WR to clear (~2 ms). GIE is restored
; only if it was set on entry. The watchdog is cleared while waiting.
        include "rt.inc"
        global  _eeprom_write
rt_eewr code
_eeprom_write:
        movwf   STK01           ; addr
        clrf    STK02
        btfsc   INTCON, 7
        bsf     STK02, 7        ; remember GIE
ew_gie:
        bcf     INTCON, 7
        btfsc   INTCON, 7
        goto    ew_gie
        bsf     STATUS, 5       ; bank 1: EEPROM registers
ew_busy:
        btfsc   (EECON2 & 0x7F), 0      ; previous write still running?
        goto    ew_busy
        movf    STK01, W
        movwf   (EEADR & 0x7F)
        movf    STK00, W
        movwf   (EEDAT & 0x7F)
        movlw   0x34
        iorwf   (EECON1 & 0x7F), F      ; WREN3 | WREN2 | WREN1
        bsf     (EECON2 & 0x7F), 0      ; WR: start programming
ew_wait:
        clrwdt
        btfsc   (EECON2 & 0x7F), 0
        goto    ew_wait
        bcf     STATUS, 5
        btfsc   STK02, 7
        bsf     INTCON, 7
        return
        end
