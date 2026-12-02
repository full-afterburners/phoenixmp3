# Makes the pipeline's modules importable the way the app's steps import them (run from pipeline/,
# beetsplugins on the path). Run the tests with tests\run.ps1, which sets up the app's environment.
import sys
from pathlib import Path

PIPELINE = Path(__file__).resolve().parent.parent / "pipeline"
for p in (PIPELINE, PIPELINE / "beetsplugins"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))
