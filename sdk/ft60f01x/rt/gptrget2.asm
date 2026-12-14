; unsigned int _gptrget2(ptr) -> W = byte1, STK00 = byte0
        include "rt.inc"
        global  __gptrget2
        extern  __fmd_cget
rt_gget2 code
__gptrget2:
        iorlw   0
        btfss   ZF
        goto    gg2_code
        movf    STK01, W
        movwf   FSR
        movf    INDF, W
        movwf   STK00
        incf    FSR, F
        movf    INDF, W
        return
gg2_code:
        call    __fmd_cget
        movwf   STK02
        call    __fmd_cget
        movwf   STK03
        movf    STK02, W
        movwf   STK00
        movf    STK03, W
        return
        end
