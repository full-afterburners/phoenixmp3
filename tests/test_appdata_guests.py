# appdata.guests(): a song's featured artists for the window (Explore's Artists pane draws them as
# credits). beets keeps every credited artist in the multi-value fields artists / mb_artistids, joined
# by its delimiter; the first is the song's own artist, the rest are its guests.
from app_backend.appdata import guests

SEP = "\\␀"   # beets.dbcore.types.MULTI_VALUE_DELIMITER


def test_one_artist_has_no_guests():
    assert guests("Ella Fitzgerald", "id-ella") == []
    assert guests("", "") == []
    assert guests(None, None) == []


def test_guests_are_the_credited_artists_after_the_first_with_their_ids():
    names = SEP.join(["$NOT", "Lil Skies", "Internet Money"])
    ids = SEP.join(["id-not", "id-skies", "id-im"])
    assert guests(names, ids) == [["Lil Skies", "id-skies"], ["Internet Money", "id-im"]]


def test_missing_ids_leave_the_name_with_an_empty_id():
    assert guests(SEP.join(["Duke Ellington", "John Coltrane"]), "id-duke") == [["John Coltrane", ""]]
    assert guests(SEP.join(["A", "B"]), None) == [["B", ""]]


def test_blank_and_repeated_guests_and_the_artist_itself_are_left_out():
    names = SEP.join(["Ye", "", "Ty Dolla $ign", "Ty Dolla $ign", "Ye"])
    ids = SEP.join(["id-ye", "", "id-ty", "id-ty", "id-ye"])
    assert guests(names, ids) == [["Ty Dolla $ign", "id-ty"]]


def test_bytes_from_sqlite_are_read_as_text():
    assert guests(SEP.join(["Ella Fitzgerald", "Louis Armstrong"]).encode(), b"id-ella" + SEP.encode() + b"id-louis") == [["Louis Armstrong", "id-louis"]]
