"""Checks one source file and writes its bytecode. Usage: compile.py SOURCE OUTPUT

It is trusted, and never runs submitted code. `python3 -m py_compile` cannot name
its output, and would write next to the read-only source.
"""

import py_compile
import sys

source, output = sys.argv[1:]
try:
    # Unchecked: the program runs without its source next to it.
    py_compile.compile(
        source,
        cfile=output,
        doraise=True,
        invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH,
    )
except py_compile.PyCompileError as error:
    sys.exit(error.msg.rstrip())
except (ValueError, RecursionError, MemoryError) as error:
    # NUL bytes, a wrong encoding, or nesting too deep for the parser.
    sys.exit(f"{type(error).__name__}: {error}")
