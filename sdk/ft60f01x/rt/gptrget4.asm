; unsigned long _gptrget4(ptr) -> W = byte3, STK00 = byte2, STK01 = byte1, STK02 = byte0
        include "rt.inc"
        global  __gptrget4
        extern  __fmd_cget
rt_gget4 code
__gptrget4:
        iorlw   0
        btfss   ZF
        goto    gg4_code
        movf    STK01, W
        movwf   FSR
        movf    INDF, W
        movwf   STK02
        incf    FSR, F
        movf    INDF, W
        movwf   STK01
        incf    FSR, F
        movf    INDF, W
        movwf   STK00
        incf    FSR, F
        movf    INDF, W
        return
gg4_code:
        call    __fmd_cget
        movwf   STK03
        call    __fmd_cget
        movwf   STK04
        call    __fmd_cget
        movwf   STK05
        call    __fmd_cget
        movwf   STK06
        movf    STK03, W
        movwf   STK02
        movf    STK04, W
        movwf   STK01
        movf    STK05, W
        movwf   STK00
        movf    STK06, W
        return
        end
