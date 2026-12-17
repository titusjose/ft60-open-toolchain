; __fmd_cjmp: computed call into a RETLW table. Caller sets PCLATH<1:0> and W (low byte of the entry's
; address); writing PCL jumps there, and the entry's RETLW returns to the caller with the value in W.
; Used by tools/peephole.py for const-table reads and constant-only switch tables. Uses no STK registers.
        include "rt.inc"
        global  __fmd_cjmp
rt_cjmp code
__fmd_cjmp:
        movwf   PCL
        end
