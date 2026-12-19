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
