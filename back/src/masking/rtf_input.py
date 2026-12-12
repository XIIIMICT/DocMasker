"""
Conservative admission for the RTF pilot; this is not an RTF renderer.

Accept only the documented subset before conversion in a separate,
OS-isolated worker with an explicitly configured converter, no network,
no service secrets, and per-job memory/CPU/time limits. Conversion must
not start if that isolation is unavailable. Render and review the exact
same validated converted DOCX; validation here is not a safety guarantee.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from src.masking import rtf_picture
from src.masking.rtf_extensions import DEFERRED_MEDIA, DEFERRED_TEXT, NEST, PERMANENTLY_BLOCKED, private_layer
from src.masking.rtf_metadata import Property, empty_datastore, read_properties

if TYPE_CHECKING:
    from pathlib import Path


_HEADER = re.compile(rb"\{\\rtf1(?=[ \t\r\n\\{}]|$)")
_SPECIAL = re.compile(rb"[{}\\\x00-\x08\x0b\x0c\x0e-\x1f]")
_CONTROL_WORD = re.compile(rb"([A-Za-z]+)(-?[0-9]+)? ?")
_HEX = re.compile(rb"[0-9A-Fa-f]{2}")
_WHITESPACE = b" \t\r\n"

# A pilot allowlist, not a list of all valid RTF. In particular object, pict,
# bin, field, external links, hidden text and revision controls are absent.
# Unsupported input must not be silently truncated or treated as plain text.
_ALLOWED_WORDS = frozenset(
    """
    rtf ansi mac pc pca ansicpg deff deflang deflangfe adeff stshfdbch stshfloch stshfhich
    stshfbi viewkind viewscale viewzk uc u
    cocoartf cocoatextscaling cocoaplatform expandedcolortbl cssrgb pardirnatural partightenfactor
    fonttbl f fnil froman fswiss fmodern fscript fdecor ftech fbidi fcharset fprq
    falt colortbl red green blue stylesheet s cs ds ts sbasedon snext sdefault
    slink sqformat spriority sautoupd slocked sunhideused shidden
    info title subject author manager company operator category keywords comment doccomm
    creatim revtim printim buptim yr mo dy hr min sec version vern edmins nofpages
    nofwords nofchars nofcharsws id generator
    listtable listoverridetable list listtemplateid listhybrid listsimple listrestarthdn
    listid listname listlevel levelnfc levelnfcn leveljc leveljcn levelfollow levelstartat
    levelspace levelindent leveltext levelnumbers levellegal levelnorestart
    listoverride listoverridecount listoverrideformat listoverridestartat lfolevel ls ilvl
    listtext pn pntext pnlvlblt pnlvlbody pnstart pnf pnfs pnb pni pntxta pntxtb
    paperw paperh margl margr margt margb gutter facingp landscape widowctrl nowidctlpar
    wraptrsp hyphauto hyphcaps hyphconsec horzdoc vertdoc nouicompat deftab
    fet aenddoc aendnotes enddoc sect sectd sbknone sbkpage sbkcol sbkodd sbkeven
    pgnrestart pgncont pgnstarts pgnarab pgnucrm pgnlcrm pgnucltr pgnlcltr
    pgwsxn pghsxn marglsxn margrsxn margtsxn margbsxn guttersxn lndscpsxn
    cols colsx headery footery titlepg header headerl headerr headerf
    footer footerl footerr footerf footnote ftnalt chftn
    par pard plain line tab page column softline softpage
    ql qr qc qj li ri fi sb sa sl slmult sbl saauto sbauto keep keepn pagebb
    outlinelevel contextualspace adjustright rin lin itap
    tx tqc tqr tqdec tldot tlhyph tlul tlth tleq
    b i ul ulnone uldb uld ulth ulw strike striked super sub nosupersub
    caps scaps fs cf cb highlight chcbpat chshdng chcfpat chbpat
    lang langfe langnp langfenp rtlch ltrch rtlpar ltrpar langfe
    rtlsect ltrsect rtlrow ltrrow loch hich dbch ab af afs altrtlch altrtlpar
    expnd expndtw kerning charscltr down up
    emdash endash emspace enspace qmspace bullet lquote rquote ldblquote rdblquote
    cell row intbl trowd trleft trgaph trrh trql trqr trqc trhdr trkeep
    trpaddl trpaddr trpaddt trpaddb trpaddfl trpaddfr trpaddft trpaddfb
    trftswidth trwwidth clvertalt clvertalc clvertalb clmgf clmrg clvmgf clvmrg
    cellx cltxlrtb cltxtbrl cltxbtlr clNoWrap clftswidth clwwidth clshdng clcfpat clcbpat
    brdrt brdrb brdrl brdrr brdrbtw brdrbar brdrnil brdrnone brdrs brdrth
    brdrdb brdrdot brdrdash brdrw brsp brdrcf
    trbrdrt trbrdrb trbrdrl trbrdrr trbrdrh trbrdrv clbrdrt clbrdrb clbrdrl clbrdrr
    """.lower().split()
)

_STARRED_DESTINATIONS = frozenset(
    ["generator", "listtable", "listoverridetable", "pn", "pntext", "listtext", "falt", "expandedcolortbl"]
)
_LITERAL_SYMBOLS = b"\\" + b"{}~-_\r\n"


@dataclass(frozen=True, slots=True)
class RtfInputLimits:
    """RTF-specific limits. Byte size must also fit the request/job budget."""

    max_bytes: int = 8 * 1024 * 1024
    max_depth: int = 128
    max_tokens: int = 500_000


class RtfInputError(ValueError):
    """The input is outside the bounded RTF pilot subset."""

    def __init__(self, message: str, *, http_status: int = 415) -> None:
        super().__init__(message)
        self.http_status = http_status
        self.code = "unsupported_rtf"
        self.diagnostic: dict[str, str | int | bool | None] | None = None


def _malformed() -> RtfInputError:
    return RtfInputError("Файл не является корректным RTF.")


def _unsupported() -> RtfInputError:
    return RtfInputError(
        "RTF содержит неподдерживаемые элементы. Сохраните копию как DOCX и загрузите её.",
        http_status=422,
    )


def _too_large() -> RtfInputError:
    return RtfInputError("RTF превышает допустимый размер или сложность.", http_status=413)


def _word(data: bytes, start: int) -> tuple[str, int, int | None]:
    control = _CONTROL_WORD.match(data, start)
    if control is None:
        raise _malformed()
    if control.end(1) - control.start(1) > 32:
        raise _unsupported()

    number: int | None = None
    if control.start(2) >= 0:
        if control.end(2) - control.start(2) > 11:
            raise _unsupported()
        number = int(control[2])
        if not (-(2**31) <= number <= 2**31 - 1):
            raise _unsupported()
    raw_name = control[1].decode("ascii")
    name = raw_name.lower()
    if (
        name in {"info", "author", "operator", "title", "subject", "keywords", "comment", "doccomm", "category"}
        and raw_name != name
    ):
        raise _unsupported()
    return name, control.end(), number


# Classification is contextual. No unknown starred destination is discarded.
_OPAQUE = frozenset(["themedata", "colorschememapping", "datastore"])
_ACTIVE = PERMANENTLY_BLOCKED | DEFERRED_TEXT | DEFERRED_MEDIA
_SETTINGS_GROUPS = frozenset(["rsidtbl", "latentstyles", "mmathpr"])
_SEPARATORS = frozenset(["ftnsep", "ftnsepc", "aftnsep", "aftnsepc"])
_SETTINGS = {
    "rsidtbl": frozenset({"rsid"}),
    "latentstyles": frozenset(
        [
            "lsdlockeddef",
            "lsdsemihiddendef",
            "lsdunhideuseddef",
            "lsdqformatdef",
            "lsdprioritydef",
            "lsdstimax",
            "lsdlockedexcept",
            "lsdlocked",
            "lsdsemihidden",
            "lsdunhideused",
            "lsdqformat",
            "lsdpriority",
        ]
    ),
    "mmathpr": frozenset(
        [
            "mbrkbin",
            "mbrkbinsub",
            "mdefjc",
            "mdispdef",
            "mintlim",
            "mlmargin",
            "mmathfont",
            "mnarylim",
            "mrmargin",
            "msmallfrac",
            "mwrapindent",
        ]
    ),
}
_SEPARATOR_FORMAT = frozenset(
    {
        "pard",
        "plain",
        "ltrpar",
        "rtlpar",
        "ltrch",
        "rtlch",
        "f",
        "fs",
        "b",
        "i",
        "ul",
        "ulnone",
        "li",
        "ri",
        "fi",
        "sl",
        "slmult",
        "sb",
        "sa",
        "lang",
        "langfe",
        "langnp",
        "langfenp",
        "par",
    }
)
_DOCUMENT_SETTINGS = frozenset(
    [
        "trackmoves",
        "trackformatting",
        "rsid",
        "rsidroot",
        "insrsid",
        "sectrsid",
        "styrsid",
        "adeflang",
        "themelang",
        "themelangcs",
        "themelangfe",
    ]
)
_STYLE_SETTINGS = frozenset(["additive", "ssemihidden"])
_DESTINATIONS = (
    frozenset(
        [
            "fonttbl",
            "colortbl",
            "stylesheet",
            "info",
            "title",
            "subject",
            "author",
            "manager",
            "company",
            "operator",
            "category",
            "keywords",
            "comment",
            "doccomm",
            "creatim",
            "revtim",
            "printim",
            "buptim",
            "generator",
            "expandedcolortbl",
            "listtable",
            "listoverridetable",
            "listtext",
            "pntext",
            "pn",
            "falt",
            "header",
            "headerl",
            "headerr",
            "headerf",
            "footer",
            "footerl",
            "footerr",
            "footerf",
            "footnote",
        ]
    )
    | _SETTINGS_GROUPS
    | _SEPARATORS
    | _OPAQUE
    | _ACTIVE
)
_STARRED = _STARRED_DESTINATIONS | _SETTINGS_GROUPS | _SEPARATORS | _OPAQUE
# RTF 1.9.1 paragraph, section and document layout properties; none emits text.
_PARAGRAPH_LAYOUT = frozenset({"widctlpar", "hyphpar", "noline", "ai", "alang", "ulc"})
_DOCUMENT_LAYOUT = frozenset(
    {"aftnnrlc", "aftnrstcont", "aftnstart", "formshade", "ftnbj", "ftnnar", "ftnrstcont", "ftnstart", "nobrkwrptbl"}
)
_SECTION_LAYOUT = frozenset({"pgndec", "saftnnrlc", "sectunlocked", "sftnnar"})
_EMPTY_ONLY = frozenset({"userprops"})
_DESTINATIONS = _DESTINATIONS | _EMPTY_ONLY
_STARRED = _STARRED | _EMPTY_ONLY
_LAYOUT = _PARAGRAPH_LAYOUT | _DOCUMENT_LAYOUT | _SECTION_LAYOUT
_TEXT_CONTEXTS = frozenset(
    {"body", "stylesheet", "header", "headerl", "headerr", "headerf", "footer", "footerl", "footerr", "footerf"}
)
_KNOWN = (
    frozenset({"panose", "xmlnstbl", "filetbl", "pgptbl"})
    | _ALLOWED_WORDS
    | _DESTINATIONS
    | _DOCUMENT_SETTINGS
    | _STYLE_SETTINGS
    | _LAYOUT
    | frozenset().union(*_SETTINGS.values())
    | {"chftnsep", "chftnsepc"}
)


# RTF 1.9.1: document compatibility switches, paragraph and table layout.
# These words never designate a text story. Keep them out of settings and metadata.
_WORD_LAYOUT = frozenset(
    [
        "wrapdefault",
        "aspalpha",
        "aspnum",
        "faauto",
        "cgrid",
        "fcs",
        "jclisttab",
        "tbllkhdrrows",
        "tbllknocolband",
        "tbllkhdrcols",
        "tblind",
        "tblindtype",
        "trftswidthb",
        "trautofit",
        "brdrtbl",
        "lastrow",
        "irow",
        "irowband",
    ]
)
_WORD_ROOT = frozenset(
    [
        "afelev",
        "validatexml",
        "krnprsnet",
        "alntblind",
        "nogrowautofit",
        "dgmargin",
        "sectdefaultcl",
        "dgvspace",
        "nolnhtadjtbl",
        "saveinvalidxml",
        "wrppunct",
        "asianbrkrule",
        "utinl",
        "sftnbj",
        "donotembedlingdata",
        "felnbrelev",
        "pgbrdrhead",
        "pgbrdrfoot",
        "grfdocevents",
        "lyttblrtgr",
        "dghspace",
        "htmautsp",
        "useltbaln",
        "ignoremixedcontent",
        "lytcalctblwd",
        "spltpgpar",
        "usenormstyforlist",
        "noafcnsttbl",
        "relyonvml",
        "indrlsweleven",
        "noxlattoyen",
        "nocxsptable",
        "splytwnine",
        "hwelev",
        "ftnlytwnine",
        "dghshow",
        "donotembedsysfont",
        "expshrtn",
        "newtblstyruls",
        "lnbrkrule",
        "nofeaturethrottle",
        "dgvorigin",
        "showplaceholdtext",
        "allowfieldendsel",
        "cachedcolbal",
        "dntblnsbdb",
        "snaptogridincell",
        "nospaceforul",
        "noindnmbrts",
        "dghorigin",
        "noqfpromote",
        "notcvasp",
        "endnhere",
        "showxmlerrors",
        "noultrlspc",
        "ilfomacatclnup",
        "dgvshow",
        "jexpand",
        "notvatxbx",
        "notbrkcnstfrctbl",
        "linex",
        "sectlinegrid",
    ]
)
_ROOT_PARAMETERS = {
    "donotembedsysfont": 1,
    "relyonvml": 0,
    "donotembedlingdata": 0,
    "grfdocevents": 0,
    "validatexml": 1,
    "showplaceholdtext": 0,
    "ignoremixedcontent": 0,
    "saveinvalidxml": 0,
    "showxmlerrors": 1,
    "dghspace": 180,
    "dgvspace": 180,
    "dghorigin": 1800,
    "dgvorigin": 1440,
    "dghshow": 1,
    "dgvshow": 1,
    "nofeaturethrottle": 1,
    "ilfomacatclnup": 0,
    "linex": 0,
    "sectlinegrid": 360,
}
_WORD_CONTEXT = {
    "fonttbl": frozenset(
        ["fbimajor", "fbiminor", "fdbmajor", "fdbminor", "fhimajor", "fhiminor", "flomajor", "flominor"]
    ),
    "colortbl": frozenset(
        [
            "caccentfive",
            "caccentfour",
            "caccentone",
            "caccentsix",
            "caccentthree",
            "caccenttwo",
            "cbackgroundone",
            "cshade",
            "ctextone",
            "ctexttwo",
            "ctint",
        ]
    ),
    "listtable": frozenset(["chhres", "fbias", "fcs", "hres", "jclisttab"]),
    "pn": frozenset(["pndec", "pnrnot", "pnindent", "pnsp", "pnhang"]),
    "stylesheet": frozenset(
        [
            "trcbpat",
            "trcfpat",
            "tsbrdrb",
            "tsbrdrdgl",
            "tsbrdrdgr",
            "tsbrdrh",
            "tsbrdrl",
            "tsbrdrr",
            "tsbrdrt",
            "tsbrdrv",
            "tscbandhorzeven",
            "tscbandhorzodd",
            "tscbandsh",
            "tscbandsv",
            "tscbandvertodd",
            "tscellcbpat",
            "tscellcfpat",
            "tscellpct",
            "tscfirstcol",
            "tscfirstrow",
            "tsclastcol",
            "tsclastrow",
            "tscnecell",
            "tscnwcell",
            "tscswcell",
            "tsrowd",
            "tsvertalt",
        ]
    ),
}
_SEPARATOR_FORMAT |= _WORD_LAYOUT | frozenset(
    ["ql", "widctlpar", "insrsid", "af", "afs", "alang", "loch", "hich", "dbch", "adjustright", "rin", "lin", "itap"]
)
_KNOWN |= _WORD_LAYOUT | _WORD_ROOT | frozenset().union(*_WORD_CONTEXT.values())

# Only reviewed, content-independent Word defaults. No runtime unzip, XML
# expansion or conversion of theme data. Match complete groups, never substrings.
_DEFAULT = re.compile(
    rb"\{\\\*\\(themedata|colorschememapping|datastore|latentstyles|xmlnstbl|wgrffmtfilter|defchp|defpap|pnseclvl|panose)(?![A-Za-z])"
)
_SHAPE = re.compile(rb"\{(?:[^{}]++|\{[^{}]*+\})*+\}")
_THEME = {
    b"themedata": (
        "5c56bfff4958cabb2ccad846d531d02b8bf23768db1a9cb275e31008eda67cb2",
        "a9c8477f0452b8669676af0423de52c46c00b60643a5f23272da18f64d3d9333",
    ),
    b"colorschememapping": ("65f3cdbc4390c81b94fa960b7362917443fc1e6a51e3f81e4cb4c4dfa09da4be",),
}
_FIXED = {
    b"latentstyles": [
        "516e918470250f30aa0db1df7d8225b4e05afa192509a915892266a9a090dafe",
        "3b594f8012a35c478ed26c189c08ec61ba0fb7916474e6088663877c558401d7",
    ],
    b"xmlnstbl": ["581b547a31e0478b043cb724b44de7ddd398770873476608585fa66d053a4b0d"],
    b"wgrffmtfilter": ["a3847131f420d696acc3d55ab5e2ec9bafb8c6fa09a53977cf950db2c570442c"],
    b"defchp": [
        "b376de9a847de77b7814e2fe9bdf4a1eb76e25b1ba79bce786e26ca1656879cc",
        "1697f4d1cf5adc8eba38692ef0097a24ee72869ccc2e8f53bbc35f3f863eaa56",
    ],
    b"defpap": [
        "f417df602b44744bb987bdbd896aeba86402c1b44359839ef9dea643c09b1565",
        "3db595a685e29935e2f35dcec437415b897c3dd3204aa115b967615e33e70088",
    ],
    b"pnseclvl": [
        "02216b6d732f26b53c9dc9ab27955dc6e71b83a3117f476c198df9cc4d82c78a",
        "06ccf64c03fb467dceebb4dc5781c28d6a0b9c6939407e8f3be856b27626951a",
        "1b5a180ffe1a257ad7486dc608acdb6a256ff688c209ad38d06b63b35c1b4771",
        "504d3d4caff523cbdb44a49f55f49eb5015c837059a8fafc1a6f849d406dc68d",
        "a42dbdaf230998b75cb8919540d391ba84a16d369f2c7c4df4e33611e27a4154",
        "abb02b4fdc80bfef49dcb1282646c4cacb6feb3a1f48e4942c85e1a2ca0b45c2",
        "ac1d8f2d4be8752687c96768c3989b6247801097e482051e3a60ae1cab4b372c",
        "ef99b9a36f5699e692478823c98880c35d301a7262fbaf8b195821e7bec42c47",
        "fcea5250a82172ab08a3137903261ba02fc276290cf7f622f7324be1a50e39c6",
    ],
}


# RTF 1.9.1, Unicode RTF. Recognize only two complete plain-text shapes.
# Neither representation can contain destinations, escapes or nested formatting.
_ALT_META = re.compile(
    rb"\{\\upr\{\\(author|operator|title|subject|keywords|comment|doccomm|category) ([ -\[\]-z|~]++)\}[\r\n]*+"
    rb"\{\\\*\\ud\\uc0\{\\\1 \{\\uc1([^{}]++)\}\}\}\}"
)
_ALT_TEXT = re.compile(rb"\{\\upr\{([^{}\\]++)\}[\r\n]*+\{\\\*\\ud ([^{}]++)\}\}")
_ALT_UNIT = re.compile(rb"\\u(-?[0-9]{1,5}) ([_?])|([ -\[\]-z|~]++)")


def _alternative(data: bytes, start: int, parent: str, uc: int) -> tuple[bytes, int, int]:
    metadata = parent == "info"
    if not metadata and (parent not in _TEXT_CONTEXTS - {"stylesheet"} or uc != 1):
        raise _unsupported()
    match = (_ALT_META if metadata else _ALT_TEXT).match(data, start, start + 32768)
    if not match:
        raise _unsupported()
    legacy, unicode_run = match.groups()[-2:]
    if metadata and not unicode_run.startswith(rb"\u"):
        raise _unsupported()
    pos = legacy_pos = 0
    while pos < len(unicode_run):
        unit = _ALT_UNIT.match(unicode_run, pos)
        if not unit:
            raise _unsupported()
        if unit[1] is not None:
            number = int(unit[1])
            if not -32768 <= number <= 32767 or not chr(number & 0xFFFF).isprintable() or 0 <= number < 128:
                raise _unsupported()
        fallback = unit[2] or unit[3]
        if not legacy.startswith(fallback, legacy_pos):
            raise _unsupported()
        legacy_pos += len(fallback)
        pos = unit.end()
    if legacy_pos != len(legacy):
        raise _unsupported()
    # Retain exactly one representation, scoped to the original group.
    result = b"{" + unicode_run + b"}"
    if metadata:
        result = b"{\\" + match[1] + rb" {\uc1" + unicode_run + b"}}"
    return result, match.end(), 4 if metadata else 2


def _default_end(data: bytes, start: int, parent: str, depth: int) -> tuple[bytes, int] | None:
    prefix = _DEFAULT.match(data, start)
    if not prefix:
        return None
    name = prefix[1]
    if name == b"panose":
        if parent == "fonttbl" and (match := re.compile(rb" [0-9a-fA-F]{20}\}").match(data, prefix.end())):
            return name, match.end()
        return None
    if depth != 1:
        return None
    group = _SHAPE.match(data, start, start + 32768)
    if not group:
        return None
    raw = group[0].replace(b"\r", b"").replace(b"\n", b"")
    if name in _THEME:
        payload = raw[len(name) + 4 : -1]
        if not re.fullmatch(rb" (?:[a-fA-F0-9]{2})+", payload):
            return None
        valid = hashlib.sha256(bytes.fromhex(payload.decode("ascii"))).hexdigest() in _THEME[name]
    elif name == b"datastore":
        valid = empty_datastore(group[0])
    else:
        valid = hashlib.sha256(raw).hexdigest() in _FIXED[name]
    return (name, group.end()) if valid else None


@dataclass(slots=True)
class _Group:
    start: int
    destination: str
    first: bool = True
    starred: bool = False
    uc: int = 1
    fallback: int = 0


def _refuse(group: _Group, word: str, offset: int, depth: int, code: str = "unsupported_rtf") -> None:
    error = _unsupported()
    error.code = code
    # These are finite vocabulary labels, not arbitrary input control names.
    error.diagnostic = {
        "destination": (word if group.first and word in _DESTINATIONS else group.destination)
        if group.destination in _DESTINATIONS | {"body"}
        else "unknown",
        "control_word": word if word in _KNOWN else "unknown",
        "group_depth": depth,
        "byte_offset": offset,
        "has_text_children": None,
        "is_starred": group.starred,
    }
    raise error


def validate_rtf_input(data: bytes, limits: RtfInputLimits = RtfInputLimits()) -> None:
    prepared_rtf(data, limits)


@dataclass(frozen=True, slots=True)
class PreparedDocument:
    data: bytes = field(repr=False)
    properties: tuple[Property, ...] = field(repr=False)
    pictures: tuple[rtf_picture.Picture, ...] = field(default=(), repr=False)


def prepared_rtf(data: bytes, limits: RtfInputLimits = RtfInputLimits()) -> bytes:
    return prepare_document(data, limits).data


def prepare_document(data: bytes, limits: RtfInputLimits = RtfInputLimits()) -> PreparedDocument:
    """
    Classify groups before conversion; never skip opaque or unknown payloads.

    Diagnostics describe the refusal prefix, not uninspected group contents.
    Binary content is refused at its control word, before reading its payload.
    """
    if len(data) > limits.max_bytes:
        raise _too_large()
    if _HEADER.match(data) is None:
        raise _malformed()
    output = bytearray()
    copied = 0
    seen_defaults: set[bytes] = set()
    properties: tuple[Property, ...] = ()
    codec = "cp1252"
    tracking = False
    pictures: list[rtf_picture.Picture] = []
    layer_count = 0
    groups = [_Group(0, "body")]
    index, tokens = 1, 1
    while index < len(data):
        group = groups[-1]
        token = data[index]
        tokens += 1
        if tokens > limits.max_tokens:
            raise _too_large()
        if group.destination == "body" and (
            token == 123 or (not group.fallback and data.startswith((rb"\v", rb"\webhidden"), index))
        ):
            if data.startswith((rtf_picture.PREFIX, rtf_picture.WRAPPER), index):
                if (
                    len(pictures) >= 4
                    or len(groups) + 1 + data.startswith(rtf_picture.WRAPPER, index) > limits.max_depth
                ):
                    raise _too_large()
                try:
                    picture, end = rtf_picture.extract(data, index)
                except ValueError:
                    raise _unsupported() from None
                pictures.append(picture)
                output.extend(data[copied:index])
                output.extend(f"{{[RTF_IMAGE_{len(pictures)}]}}".encode("ascii"))
                group.fallback = 0
                copied = index = end
                continue
            try:
                layer = private_layer(data, index, codec, group.uc, tracking)
            except ValueError:
                raise _unsupported() from None
            if layer:
                private, end = layer
                layer_count += 1
                tokens += end - index
                if tokens > limits.max_tokens or layer_count > 2048 or len(groups) + 1 > limits.max_depth:
                    raise _too_large()
                output.extend(data[copied:index])
                output.extend(f"{{[RTF_{private.kind.upper()}_{layer_count}]}}".encode("ascii"))
                group.fallback = 0
                copied = index = end
                continue
        if token == ord("{"):
            if group.destination in _EMPTY_ONLY:
                _refuse(group, "", index, len(groups), "rtf_settings_text")
            group.fallback = 0
            if group.destination == "body" and (nested := NEST.match(data, index, index + 4096)):
                tokens += nested.end() - index
                if tokens > limits.max_tokens or len(groups) + 1 > limits.max_depth:
                    raise _too_large()
                index = nested.end()
                continue
            if data.startswith(rb"{\*\userprops", index):
                if len(groups) != 1 or b"userprops" in seen_defaults:
                    raise _unsupported()
                seen_defaults.add(b"userprops")
                end = index + 1
                level = 1
                while level and end < min(index + 32768, len(data)):
                    level += (data[end] == 123) - (data[end] == 125)
                    if len(groups) + level > limits.max_depth:
                        raise _too_large()
                    end += 1
                tokens += end - index
                if tokens > limits.max_tokens:
                    raise _too_large()
                if level:
                    raise _malformed()
                try:
                    properties = read_properties(data[index:end], codec, group.uc)
                except ValueError:
                    raise _unsupported() from None
                output.extend(data[copied:index])
                output.extend(b"{}")
                copied = index = end
                continue
            if data.startswith(rb"{\upr", index):
                value, end, extra_depth = _alternative(data, index, group.destination, group.uc)
                tokens += end - index
                if tokens > limits.max_tokens or len(groups) + extra_depth > limits.max_depth:
                    raise _too_large()
                output.extend(data[copied:index])
                output.extend(value)
                copied = index = end
                continue
            if default := _default_end(data, index, group.destination, len(groups)):
                key, end = default
                if len(groups) == 1:
                    if key != b"pnseclvl" and key in seen_defaults:
                        _refuse(group, key.decode("ascii"), index, len(groups))
                    seen_defaults.add(key)
                tokens += data.count(b"\\", index, end) + data.count(b"{", index, end) * 2
                if (
                    tokens > limits.max_tokens
                    or len(groups) + (2 if data.count(b"{", index, end) > 1 else 1) > limits.max_depth
                ):
                    raise _too_large()
                output.extend(data[copied:index])
                output.extend(b"{}")
                copied = index = end
                continue
            groups.append(_Group(index, group.destination, uc=group.uc))
            if len(groups) > limits.max_depth:
                raise _too_large()
            index += 1
            continue
        if token == ord("}"):
            groups.pop()
            index += 1
            if not groups:
                if data[index:].strip(_WHITESPACE):
                    raise _malformed()
                return PreparedDocument(bytes(output) + data[copied:] if copied else data, properties, tuple(pictures))
            continue
        if token != ord("\\"):
            if token < 32 and token not in _WHITESPACE:
                raise _malformed()
            boundary = _SPECIAL.search(data, index)
            end = boundary.start() if boundary else len(data)
            if end == index:
                raise _malformed()
            chunk = data[index:end]
            if chunk.strip(_WHITESPACE):
                if group.destination in _SETTINGS_GROUPS | _SEPARATORS | _EMPTY_ONLY:
                    _refuse(group, "", index, len(groups), "rtf_settings_text")
                group.first = False
            consumed = len(chunk) - chunk.count(b"\r") - chunk.count(b"\n")
            group.fallback = max(0, group.fallback - consumed)
            index = end
            continue
        start = index
        index += 1
        if index == len(data):
            raise _malformed()
        symbol = data[index]
        if symbol in _LITERAL_SYMBOLS or symbol == ord("'"):
            if group.destination in _SETTINGS_GROUPS | _SEPARATORS | _EMPTY_ONLY:
                _refuse(group, "", start, len(groups), "rtf_settings_text")
            if symbol == ord("'"):
                if _HEX.match(data, index + 1) is None:
                    raise _malformed()
                index += 3
            else:
                index += 1
            group.first = False
            group.fallback = max(0, group.fallback - 1)
            continue
        starred = symbol == ord("*")
        if starred:
            if group.destination == "stylesheet" and data[index + 1 : index + 3] == b"\r\n":
                index += 2
            if (
                not group.first
                or group.starred
                or data[group.start + 1 : start].strip(_WHITESPACE)
                or data[index + 1 : index + 2] != b"\\"
            ):
                raise _malformed()
            group.starred = True
            index += 2
            start = index - 1
        word, index, number = _word(data, index)
        if word == "rtf" and (start != 1 or number != 1):
            raise _malformed()
        if word in _OPAQUE:
            _refuse(group, word, start, len(groups), "rtf_opaque_payload")
        if word == "revisions" and not starred and len(groups) == 1 and number in (None, 1) and not tracking:
            tracking = True
            output.extend(data[copied:start])
            output.extend(b"{}")
            copied = index
            continue
        if word == "nestcell" and not starred and group.destination == "body" and number is None:
            group.first = False
            continue
        if word in _ACTIVE:
            _refuse(group, word, start, len(groups), "rtf_active_content")
        if (
            starred
            and word not in _STARRED
            and not (group.destination == "stylesheet" and word in {"cs", "ts"} and number is not None)
        ):
            _refuse(group, word, start, len(groups))
        if word == "ansicpg" and len(groups) == 1 and number in {1251, 1252, 65001}:
            codec = "utf-8" if number == 65001 else f"cp{number}"
        if word in _EMPTY_ONLY:
            _refuse(group, word, start, len(groups))
        if (
            word in _LAYOUT
            and group.destination not in _SEPARATORS
            and group.destination not in (_TEXT_CONTEXTS if word in _PARAGRAPH_LAYOUT else {"body"})
        ):
            _refuse(group, word, start, len(groups))
        if word in _DESTINATIONS:
            if not group.first:
                _refuse(group, word, start, len(groups))
            if group.destination in _SETTINGS_GROUPS | _SEPARATORS | _EMPTY_ONLY and word != group.destination:
                _refuse(group, word, start, len(groups))
            group.destination = word
        elif group.destination in _EMPTY_ONLY:
            _refuse(group, word, start, len(groups), "rtf_settings_text")
        elif group.destination in _SETTINGS_GROUPS:
            if word not in _SETTINGS[group.destination]:
                _refuse(group, word, start, len(groups))
        elif group.destination in _SEPARATORS:
            if word not in {"chftnsep", "chftnsepc"} | _SEPARATOR_FORMAT:
                _refuse(group, word, start, len(groups), "rtf_settings_text")
        elif word in {"chftnsep", "chftnsepc"}:
            _refuse(group, word, start, len(groups), "rtf_settings_text")
        elif word in _WORD_ROOT and len(groups) == 1:
            if number != _ROOT_PARAMETERS.get(word) and not (word == "dghorigin" and number == 1440):
                _refuse(group, word, start, len(groups))
        elif (
            word in _WORD_LAYOUT and group.destination in _TEXT_CONTEXTS | {"pntext", "listtext"}
        ) or word in _WORD_CONTEXT.get(group.destination, ()):
            pass
        elif word not in _ALLOWED_WORDS | _DOCUMENT_SETTINGS | _LAYOUT | (
            _STYLE_SETTINGS if group.destination == "stylesheet" else frozenset()
        ):
            _refuse(group, word, start, len(groups))
        if word == "uc":
            if number is None or not 0 <= number <= 16:
                raise _unsupported()
            group.uc = number
        if word == "u":
            if number is None or not -32768 <= number <= 32767:
                raise _unsupported()
            group.fallback = group.uc
        group.first = False
    raise _malformed()


def validate_rtf_input_path(path: Path, limits: RtfInputLimits = RtfInputLimits()) -> None:
    """Read only a bounded prefix from an upload already in the private spool."""
    with path.open("rb") as stream:
        validate_rtf_input(stream.read(limits.max_bytes + 1), limits)


@dataclass(frozen=True, slots=True)
class ExternalField:
    instruction: str
    group_depth: int
    byte_offset: int


@dataclass(frozen=True, slots=True)
class FieldScanResult:
    complete: bool
    findings: tuple[ExternalField, ...]
    reason: str | None = None


def scan_rtf_for_external_fields(data: bytes, limits: RtfInputLimits = RtfInputLimits()) -> FieldScanResult:
    """Independent bounded lexical field barrier, without destination policies."""
    if len(data) > limits.max_bytes or _HEADER.match(data) is None:
        return FieldScanResult(complete=False, findings=(), reason="invalid_or_oversized_rtf")
    groups: list[dict] = []
    fields: list[ExternalField] = []
    instructions: list[list[str]] = []
    state = {"field": -1, "instruction": False, "uc": 1, "fallback": 0}
    index, tokens = 0, 0

    def emit(character: str) -> None:
        if state["instruction"] and state["field"] >= 0:
            target = instructions[state["field"]]
            if len(target) >= 1024:
                raise _too_large()
            target.append(character)

    try:
        while index < len(data):
            tokens += 1
            if tokens > limits.max_tokens:
                raise _too_large()
            byte = data[index]
            if byte == 123:
                state["fallback"] = 0
                groups.append(state.copy())
                state = state.copy()
                if len(groups) > limits.max_depth:
                    raise _too_large()
                index += 1
            elif byte == 125:
                if not groups:
                    raise _malformed()
                state = groups.pop()
                index += 1
                if not groups:
                    if data[index:].strip(_WHITESPACE):
                        raise _malformed()
                    break
            elif byte != 92:
                tokens -= 1
                if byte < 32 and byte not in _WHITESPACE:
                    raise _malformed()
                if byte not in b"\r\n":
                    if state["fallback"]:
                        state["fallback"] -= 1
                    else:
                        emit(chr(byte) if byte < 128 else "?")
                index += 1
            else:
                start = index
                index += 1
                if index == len(data):
                    raise _malformed()
                symbol = data[index]
                if symbol == 42:
                    index += 1
                    continue
                if symbol in _LITERAL_SYMBOLS or symbol == 39:
                    character = chr(symbol)
                    if symbol == 39:
                        if _HEX.match(data, index + 1) is None:
                            raise _malformed()
                        character = chr(int(data[index + 1 : index + 3], 16))
                        index += 2
                    if state["fallback"]:
                        state["fallback"] -= 1
                    else:
                        emit(character)
                    index += 1
                    continue
                word, index, number = _word(data, index)
                if word == "bin":
                    if number is None or number < 0 or number > len(data) - index:
                        raise _malformed()
                    if state["instruction"]:
                        raise _unsupported()
                    index += number
                    continue
                if word == "field":
                    if len(fields) >= 20:
                        raise _too_large()
                    state["field"] = len(fields)
                    state["instruction"] = False
                    fields.append(ExternalField("UNKNOWN_FIELD", len(groups), start))
                    instructions.append([])
                elif word == "fldinst":
                    if state["field"] < 0:
                        raise _malformed()
                    state["instruction"] = True
                elif word == "uc":
                    if number is None or not 0 <= number <= 16:
                        raise _unsupported()
                    state["uc"] = number
                elif word == "u":
                    if number is None or not -32768 <= number <= 32767:
                        raise _unsupported()
                    emit(chr(number & 0xFFFF))
                    state["fallback"] = state["uc"]
                elif state["fallback"]:
                    state["fallback"] -= 1
        if groups:
            raise _malformed()
    except RtfInputError:
        return FieldScanResult(complete=False, findings=(), reason="incomplete_field_scan")
    result = []
    for item, text in zip(fields, instructions, strict=True):
        match = re.match(r"\s*([A-Za-z]+)", "".join(text))
        name = match[1].upper() if match else "UNKNOWN_FIELD"
        result.append(
            ExternalField(
                name if name in {"INCLUDETEXT", "INCLUDEPICTURE", "LINK"} else "UNKNOWN_FIELD",
                item.group_depth,
                item.byte_offset,
            )
        )
    return FieldScanResult(complete=True, findings=tuple(result))


@dataclass(frozen=True, slots=True)
class PreflightResult:
    ok: bool
    reason: str | None
    diagnostics: tuple[dict, ...] = ()


def preflight_rtf(data: bytes, limits: RtfInputLimits = RtfInputLimits()) -> PreflightResult:
    """Return a result while preserving the existing raising validation API."""
    try:
        validate_rtf_input(data, limits)
    except RtfInputError as error:
        reason = "too_large" if error.http_status == 413 else error.code
        return PreflightResult(ok=False, reason=reason, diagnostics=(error.diagnostic or {"reason": reason},))
    return PreflightResult(ok=True, reason=None)
