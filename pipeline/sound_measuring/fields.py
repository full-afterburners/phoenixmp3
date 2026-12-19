# Every library field the sound_measuring subsystem writes or reads, in one place. All are beets flexible
# attributes kept in library.db only, never written into the music files.
BASIC = ("sound_bpm", "sound_energy", "sound_bright", "sound_pulse", "sound_modality")   # basic.Meter, the whole song
BASIC_STAMP = "sound_of"                  # [basic.VERSION, path, length] the basic numbers belong to
HEARD = ("sound_vocal", "sound_speech", "sound_acoustic", "sound_electronic", "sound_dance")   # listen.GROUPS
HEARD_TOP = "sound_heard"                 # the top classes heard, JSON [[name, score], ...]
FP, CLS = "sound_fp", "sound_cls"         # listen.pack()ed: 32 fingerprint directions, 60 class scores
FLAT, SUB = "sound_flat", "sound_sub"     # whole-song distortion (spectral flatness) and sub-bass share
HEARD_STAMP = "sound_heard_of"            # [listen.VERSION, path, length] everything heard belongs to
LISTENING = (*HEARD, HEARD_TOP, FP, CLS, FLAT, SUB)   # written together by one listening pass
# the song's shape (shape.Meter; its barcode strip lives in barcodes.db, not here), all from the loudness per slice:
SHAPE_SWING = "sound_swing"     # how much the loudness swings (dB, spread of the slices)
SHAPE_BUILD = "sound_build"     # the last third's loudness minus the first third's (dB): > 0 builds up
SHAPE_RANGE = "sound_range"     # dynamic range: the loud slices minus the quiet ones (dB, 95th - 10th percentile)
SHAPE_INTRO = "sound_intro"     # the first tenth's loudness against the song's middle (dB): < 0 a quiet start
SHAPE_OUTRO = "sound_outro"     # the last tenth's the same way: < 0 it fades out
SHAPE_LIVELY = "sound_lively"   # where the liveliest part (the loudest fifth) starts, 0-1 of the song
SHAPE = (SHAPE_SWING, SHAPE_BUILD, SHAPE_RANGE, SHAPE_INTRO, SHAPE_OUTRO, SHAPE_LIVELY)
SHAPE_STAMP = "sound_shape_of"  # [shape.VERSION, path, length] the shape belongs to
