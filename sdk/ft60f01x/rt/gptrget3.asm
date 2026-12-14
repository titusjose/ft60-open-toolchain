; 3-byte object (e.g. a generic pointer) -> W = byte2, STK00 = byte1, STK01 = byte0
        include "rt.inc"
        global  __gptrget3
        extern  __fmd_cget
rt_gget3 code
__gptrget3:
        iorlw   0
        btfss   ZF
        goto    gg3_code
        movf    STK01, W
        movwf   FSR
        movf    INDF, W
        movwf   STK01
        incf    FSR, F
        movf    INDF, W
        movwf   STK00
        incf    FSR, F
        movf    INDF, W
        return
gg3_code:
        call    __fmd_cget
        movwf   STK02
        call    __fmd_cget
        movwf   STK03
        call    __fmd_cget
        movwf   STK04
        movf    STK02, W
        movwf   STK01
        movf    STK03, W
        movwf   STK00
        movf    STK04, W
        return
        end
