# Матрица RTF для проверки контракта

Исторический снимок обсуждения до реализации, а не текущий allowlist. Актуальная политика: [RTF_POLICY.md](RTF_POLICY.md). После снимка отдельно проверены layout properties `ai`, `alang`, `widctlpar`, `hyphpar`, `noline`, `ulc` и документные/секционные свойства минимального экспорта LibreOffice; только пустой starred `userprops` допускается. Слова со статусом pending сами по себе ничего не разрешают.

Документ для обсуждения. Рабочий код этим файлом не меняется. Статус REFUSE pending запрещает расширение допуска до проверки семантики и отдельного теста. Это не заявление, что конструкция запрещена стандартом.

В исходном списке 190 control words, а не 190 destinations. Флаги и параметры должны находиться в ControlRule, не в DESTINATION_POLICIES. Контексты получены из доверенного синтетического Word-export без вывода текста.

Источник: [RTF 1.9.1 — копия исходного Microsoft DOCX](https://github.com/Sicos1977/MSGReader/blob/master/_documentation_/Word2007RTFSpec9.docx). SHA-1 совпал с архивным Microsoft Download Center; SHA-256 исходника спецификации: `d776d05c30a9a4da37685d5a7924a14b5e720b22647365877e7372d30332fc3a`. Номера P — индексы w:p от нуля, извлечённые из word/document.xml; не номера печатных страниц. Спецификация описывает синтаксис и семантику, а решение admit/refuse принадлежит нашему MVP. Нахождение слова не является доказательством безопасности.

| Control | Наблюдавшийся destination / head | Класс | Предложенная политика | RTF 1.9.1, P |
|---|---|---|---|---|
| `additive` | stylesheet/cs | FORMATTING scalar | ADMIT only in stylesheet context | 883, 910, 960, 4732, 12325 |
| `adeflang` | body/rtf | SETTINGS scalar | ADMIT setting; revisions independently REFUSE | 466, 490, 12328 |
| `afelev` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2309, 12349 |
| `aftnsep` | aftnsep/aftnsep | separator destination/anchor | STRUCTURED: anchors only; literal text REFUSE | 1902, 12430 |
| `aftnsepc` | aftnsepc/aftnsepc | separator destination/anchor | STRUCTURED: anchors only; literal text REFUSE | 1904, 12433 |
| `ai` | stylesheet/cs, stylesheet/s, stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 6511, 6529, 12442 |
| `alang` | aftnsep/aftnsep, aftnsepc/aftnsepc, body/rtf, ftnsep/ftnsep, ftnsepc/ftnsepc, headerr/headerr, stylesheet/ql, stylesheet/s, stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 6531, 12445 |
| `allowfieldendsel` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2179, 12448 |
| `alntblind` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2139, 12454 |
| `asianbrkrule` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2163, 12487 |
| `aspalpha` | aftnsep/aftnsep, aftnsepc/aftnsepc, body/defpap, body/rtf, ftnsep/ftnsep, ftnsepc/ftnsepc, headerr/headerr, stylesheet/ql, stylesheet/s, stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 875, 959, 960, 963, 3268, 4611 |
| `aspnum` | aftnsep/aftnsep, aftnsepc/aftnsepc, body/defpap, body/rtf, ftnsep/ftnsep, ftnsepc/ftnsepc, headerr/headerr, stylesheet/ql, stylesheet/s, stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 875, 959, 960, 963, 3270, 4611 |
| `caccentfive` | colortbl/colortbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 793, 839, 7631, 12787 |
| `caccentfour` | colortbl/colortbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 793, 837, 7631, 12790 |
| `caccentone` | colortbl/colortbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 793, 802, 831, 7631, 7722, 7723 |
| `caccentsix` | colortbl/colortbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 793, 841, 7631, 12796 |
| `caccentthree` | colortbl/colortbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 793, 835, 7631, 12799 |
| `caccenttwo` | colortbl/colortbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 793, 833, 7631, 12802 |
| `cachedcolbal` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2311, 12805 |
| `cbackgroundone` | colortbl/colortbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 793, 847, 12817 |
| `cgrid` | aftnsep/aftnsep, aftnsepc/aftnsepc, body/rtf, ftnsep/ftnsep, ftnsepc/ftnsepc, headerr/headerr, stylesheet/ql, stylesheet/s, stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 959, 960, 963, 4611, 4670, 4732 |
| `chftnsep` | aftnsep/rtlch, ftnsep/rtlch | separator destination/anchor | STRUCTURED: anchors only; literal text REFUSE | 6589, 12913 |
| `chftnsepc` | aftnsepc/rtlch, ftnsepc/rtlch | separator destination/anchor | STRUCTURED: anchors only; literal text REFUSE | 6591, 12916 |
| `chhres` | listlevel/listlevel | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 6703, 6725, 12922 |
| `colorschememapping` | colorschememapping/colorschememapping | OPAQUE destination | REFUSE | 509, 513, 516, 13162 |
| `cshade` | colortbl/colortbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 791, 802, 804, 818, 819, 820 |
| `ctextone` | colortbl/colortbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 794, 849, 13210 |
| `ctexttwo` | colortbl/colortbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 794, 853, 13213 |
| `ctint` | colortbl/colortbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 791, 802, 804, 815, 816, 822 |
| `datastore` | datastore/datastore | OPAQUE destination | REFUSE | 7096, 13240 |
| `defchp` | body/defchp | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 869, 13249 |
| `defpap` | body/defpap | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 871, 875, 13264 |
| `dghorigin` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2425, 11064, 13300 |
| `dghshow` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2429, 11068, 13303 |
| `dghspace` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2421, 11060, 13306 |
| `dgmargin` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2435, 11350, 13309 |
| `dgvorigin` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2427, 11066, 13315 |
| `dgvshow` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2431, 11070, 13318 |
| `dgvspace` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2423, 11062, 13321 |
| `dntblnsbdb` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2101, 13333 |
| `donotembedlingdata` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1762, 13375 |
| `donotembedsysfont` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1759, 13378 |
| `endnhere` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 220, 2723, 10576, 13675 |
| `expshrtn` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2103, 2196, 2208, 13693 |
| `faauto` | aftnsep/aftnsep, aftnsepc/aftnsepc, body/defpap, body/rtf, ftnsep/ftnsep, ftnsepc/ftnsepc, headerr/headerr, stylesheet/ql, stylesheet/s, stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 875, 959, 960, 963, 3181, 4611 |
| `fbias` | listlevel/listlevel | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 601, 602, 13726 |
| `fbimajor` | fonttbl/fbimajor | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 529, 739, 13735 |
| `fbiminor` | fonttbl/fbiminor | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 529, 747, 13738 |
| `fcs` | aftnsep/aftnsep, aftnsep/rtlch, aftnsepc/aftnsepc, aftnsepc/rtlch, body/rtf, body/rtlch, ftnsep/ftnsep, ftnsep/rtlch, ftnsepc/ftnsepc, ftnsepc/rtlch, headerr/headerr, headerr/rtlch, listlevel/listlevel, stylesheet/cs, stylesheet/ql, stylesheet/s, stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1455, 6490, 6492, 6494, 6496, 6498 |
| `fdbmajor` | fonttbl/fdbmajor | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 529, 737, 13750 |
| `fdbminor` | fonttbl/fdbminor | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 529, 745, 13753 |
| `felnbrelev` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2226, 13759 |
| `fhimajor` | fonttbl/fhimajor | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 529, 735, 13828 |
| `fhiminor` | fonttbl/fhiminor | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 529, 743, 13831 |
| `flomajor` | fonttbl/flomajor | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 529, 733, 13882 |
| `flominor` | fonttbl/flominor | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 529, 741, 13885 |
| `formshade` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2350, 13945 |
| `ftnbj` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 220, 1914, 10576, 13999 |
| `ftnlytwnine` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2133, 14008 |
| `ftnsep` | ftnsep/ftnsep | separator destination/anchor | STRUCTURED: anchors only; literal text REFUSE | 1896, 14083 |
| `ftnsepc` | ftnsepc/ftnsepc | separator destination/anchor | STRUCTURED: anchors only; literal text REFUSE | 1898, 14086 |
| `grfdocevents` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1705, 14122 |
| `hres` | listlevel/listlevel | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 6703, 6706, 6726, 14185 |
| `htmautsp` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2135, 14194 |
| `hwelev` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2297, 14206 |
| `ignoremixedcontent` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1771, 14230 |
| `ilfomacatclnup` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1691, 14233 |
| `indrlsweleven` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2243, 14245 |
| `insrsid` | aftnsep/rtlch, aftnsepc/rtlch, body/rtlch, ftnsep/rtlch, ftnsepc/rtlch, headerr/rtlch | SETTINGS scalar | ADMIT setting; revisions independently REFUSE | 1404, 1415, 1417, 1419, 1455, 4736 |
| `jclisttab` | listlevel/listlevel, stylesheet/s | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1174, 1328, 14308 |
| `jexpand` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1701, 11054, 14275 |
| `krnprsnet` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2338, 14302 |
| `latentstyles` | latentstyles/latentstyles | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1094, 1107, 1158, 14329 |
| `linex` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 220, 2865, 10576, 14428 |
| `lnbrkrule` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2147, 2194, 2206, 14503 |
| `lsdlocked` | lsdlockedexcept/lsdlockedexcept | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1100, 1152, 14521 |
| `lsdlockeddef` | latentstyles/latentstyles | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1094, 1110, 1111, 1117, 1155, 1158 |
| `lsdlockedexcept` | lsdlockedexcept/lsdlockedexcept | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1096, 1113, 1114, 1116, 1158, 14527 |
| `lsdpriority` | lsdlockedexcept/lsdlockedexcept | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1100, 1128, 1132, 14530 |
| `lsdprioritydef` | latentstyles/latentstyles | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1094, 1127, 1135, 14533 |
| `lsdqformat` | lsdlockedexcept/lsdlockedexcept | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1100, 1125, 1147, 14536 |
| `lsdqformatdef` | latentstyles/latentstyles | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1094, 1124, 1150, 14539 |
| `lsdsemihidden` | lsdlockedexcept/lsdlockedexcept | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1100, 1119, 1142, 14542 |
| `lsdsemihiddendef` | latentstyles/latentstyles | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1094, 1118, 1145, 14545 |
| `lsdstimax` | latentstyles/latentstyles | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1094, 1109, 1158, 14548 |
| `lsdunhideused` | lsdlockedexcept/lsdlockedexcept | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1100, 1122, 1137, 14551 |
| `lsdunhideuseddef` | latentstyles/latentstyles | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1094, 1121, 1140, 14554 |
| `lytcalctblwd` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2141, 14578 |
| `lyttblrtgr` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2143, 14587 |
| `mbrkBin` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4776, 5070, 5082, 14680 |
| `mbrkBinSub` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4776, 5072, 5081, 14683 |
| `mdefJc` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4776, 5122, 5123, 5145, 5282, 14707 |
| `mdispDef` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4776, 5144, 14725 |
| `mintLim` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4776, 5195, 5197, 14788 |
| `mlMargin` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4776, 5145, 5222, 14818 |
| `mmathFont` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4776, 4790, 5229, 14830 |
| `mmathPr` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4760, 4774, 5233, 14836 |
| `mnaryLim` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4776, 5262, 5264, 15031 |
| `mrMargin` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4776, 5145, 5308, 15091 |
| `msmallFrac` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4776, 5362, 15115 |
| `mwrapIndent` | mmathpr/mmathpr | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 4776, 5145, 5453, 5456, 15208 |
| `newtblstyruls` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2185, 15232 |
| `noafcnsttbl` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2214, 15238 |
| `nobrkwrptbl` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2165, 15241 |
| `nocxsptable` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2259, 15253 |
| `nofeaturethrottle` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2190, 2191, 2200, 2203, 2212, 15265 |
| `nogrowautofit` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2183, 15274 |
| `noindnmbrts` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2224, 15277 |
| `nolnhtadjtbl` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2151, 15289 |
| `noqfpromote` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 967, 15304 |
| `nospaceforul` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2113, 2193, 2205, 15313 |
| `notbrkcnstfrctbl` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2326, 15322 |
| `notcvasp` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2269, 15325 |
| `notvatxbx` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2279, 15328 |
| `noultrlspc` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2115, 15334 |
| `noxlattoyen` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2117, 2195, 2207, 15346 |
| `panose` | panose/panose | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 533, 597, 15481 |
| `pgbrdrfoot` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2441, 3023, 15514 |
| `pgbrdrhead` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2439, 3021, 15517 |
| `pndec` | body/pnseclvl, pn/pn | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3419, 3462, 15811 |
| `pnhang` | body/pnseclvl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3430, 3456, 15841 |
| `pnindent` | body/pnseclvl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3429, 3562, 15847 |
| `pnlcltr` | body/pnseclvl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3419, 3468, 15856 |
| `pnlcrm` | body/pnseclvl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3419, 3470, 15859 |
| `pnrnot` | pn/pn | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3602, 15907 |
| `pnseclvl` | body/pnseclvl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2731, 3407, 3445, 15928 |
| `pnucltr` | body/pnseclvl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3419, 3464, 15949 |
| `pnucrm` | body/pnseclvl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3419, 3466, 15952 |
| `relyonvml` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1746, 16192 |
| `rsid` | rsidtbl/rsidtbl | SETTINGS scalar | ADMIT setting; revisions independently REFUSE | 185, 1407, 1413, 16249 |
| `rsidroot` | body/rtf | SETTINGS scalar | ADMIT setting; revisions independently REFUSE | 1420, 16252 |
| `rsidtbl` | rsidtbl/rsidtbl | SETTINGS destination/member | STRUCTURED: known controls only; names/text REFUSE until inventoried | 1407, 1411, 16255 |
| `saveinvalidxml` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1775, 16387 |
| `sectdefaultcl` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3046, 11343, 16435 |
| `sectlinegrid` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3044, 11341, 16441 |
| `sectrsid` | body/rtf | SETTINGS scalar | ADMIT setting; revisions independently REFUSE | 1426, 16447 |
| `sftnbj` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2762, 16462 |
| `showplaceholdtext` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1764, 16555 |
| `showxmlerrors` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1780, 16558 |
| `snaptogridincell` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2159, 16651 |
| `spltpgpar` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2286, 16675 |
| `splytwnine` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2131, 16678 |
| `ssemihidden` | stylesheet/cs, stylesheet/s, stylesheet/ts | FORMATTING scalar | ADMIT only in stylesheet context | 883, 932, 960, 1119, 1120, 1143 |
| `styrsid` | stylesheet/cs, stylesheet/ql, stylesheet/s, stylesheet/ts | SETTINGS scalar | ADMIT setting; revisions independently REFUSE | 883, 930, 4732, 16762 |
| `tblind` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 4273, 4278, 4279, 16804 |
| `tblindtype` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 4274, 4275, 4277, 16807 |
| `themedata` | themedata/themedata | OPAQUE destination | REFUSE | 498, 503, 16876 |
| `themelang` | body/rtf | SETTINGS scalar | ADMIT setting; revisions independently REFUSE | 1740, 16879 |
| `themelangcs` | body/rtf | SETTINGS scalar | ADMIT setting; revisions independently REFUSE | 1744, 16882 |
| `themelangfe` | body/rtf | SETTINGS scalar | ADMIT setting; revisions independently REFUSE | 1742, 16885 |
| `trackformatting` | body/rtf | SETTINGS scalar | ADMIT setting; revisions independently REFUSE | 1769, 16990 |
| `trackmoves` | body/rtf | SETTINGS scalar | ADMIT setting; revisions independently REFUSE | 1767, 16993 |
| `trcbpat` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 4296, 17059 |
| `trcfpat` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 4298, 17062 |
| `trftsWidthB` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 960, 4004, 4259, 4609, 4617, 4621 |
| `tsbrdrb` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 960, 1072, 4732, 17263 |
| `tsbrdrdgl` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 960, 1082, 4732, 17266 |
| `tsbrdrdgr` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 960, 1084, 4732, 17269 |
| `tsbrdrh` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 960, 1078, 4732, 17272 |
| `tsbrdrl` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 960, 1074, 4732, 17275 |
| `tsbrdrr` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 960, 1076, 4732, 17278, 17281 |
| `tsbrdrt` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 960, 1070, 4732, 17284 |
| `tsbrdrv` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 960, 1080, 4732, 17287 |
| `tscbandhorzeven` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3151, 4732, 4736, 17290 |
| `tscbandhorzodd` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3149, 4732, 17293 |
| `tscbandsh` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1086, 4732, 4736, 17296 |
| `tscbandsv` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1088, 17299 |
| `tscbandvertodd` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3153, 17305 |
| `tscellcbpat` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1042, 4732, 17308 |
| `tscellcfpat` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1040, 4732, 17311 |
| `tscellpct` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1044, 4732, 17338 |
| `tscfirstcol` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3145, 4732, 17347 |
| `tscfirstrow` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3141, 4732, 4736, 17350 |
| `tsclastcol` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3147, 4732, 17353 |
| `tsclastrow` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3143, 4732, 17356 |
| `tscnecell` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3159, 17359 |
| `tscnwcell` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3157, 17362 |
| `tscswcell` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 3161, 17368 |
| `tsrowd` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 885, 908, 960, 4732, 17377 |
| `tsvertalt` | stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 960, 1032, 4732, 17386 |
| `useltbaln` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2137, 17497 |
| `usenormstyforlist` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1789, 17500 |
| `utinl` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2316, 17509 |
| `validatexml` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1750, 1779, 17515 |
| `wgrffmtfilter` | body/wgrffmtfilter | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1793, 1834, 17575 |
| `widctlpar` | aftnsep/aftnsep, aftnsepc/aftnsepc, body/defpap, body/rtf, ftnsep/ftnsep, ftnsepc/ftnsepc, headerr/headerr, stylesheet/ql, stylesheet/s, stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 875, 959, 960, 963, 3128, 4611 |
| `wrapdefault` | aftnsep/aftnsep, aftnsepc/aftnsepc, body/defpap, body/rtf, ftnsep/ftnsep, ftnsepc/ftnsepc, headerr/headerr, stylesheet/ql, stylesheet/s, stylesheet/ts | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 875, 3836, 3916, 17602 |
| `wrppunct` | body/rtf | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 2161, 17620 |
| `xmlns` | xmlnstbl/xmlns | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1639, 1642, 1649, 7003, 7020, 7024 |
| `xmlnstbl` | xmlnstbl/xmlnstbl | unapproved MVP construct | REFUSE pending semantic/context review; not a claim of invalid RTF | 1637, 1642, 1647, 17653 |

## Что эта таблица не утверждает

Полная семантическая проверка каждого из 190 слов ещё не выполнена. Для неподтверждённых конструкций явно сохранён отказ; неизвестные слова не превращены автоматически в безопасные настройки. Панose содержит структурированные данные шрифта, latentstyles может содержать PCDATA имён стилей, xmlnstbl/filetbl — строки и пути. Их нельзя разрешить универсальным skip.

Текст документа, имена авторов, значения параметров, пути из исходного Word-export и содержимое payload в таблицу не включены.

## 2026-12-12. Дополнение по Word 16.112.1 для macOS

Исторические отказы выше сохранены. Новые исключения основаны на проверенных
синтетических экспортах. Правила описаны в [RTF_POLICY.md](RTF_POLICY.md),
тесты в [test_word_rtf.py](../back/tests/test_word_rtf.py).

| Конструкция | Изменение | Проверка |
|---|---|---|
| `themedata`, `colorschememapping` | REFUSE → ADMIT только для двух проверенных архивов тем и одной схемы по SHA-256 | Пять экспортов с текстом, Unicode, таблицей, колонтитулами и списком прошли сверку. Изменённые тема и схема отклонены |
| `datastore` | REFUSE → ADMIT только для пустого блока Word в корне | Непустой блок отклонён до конвертации |
| `panose` | REFUSE → ADMIT только для 10 байт в hex внутри таблицы шрифтов | Неверная длина отклонена |
| `latentstyles`, `xmlnstbl`, `wgrffmtfilter`, `defchp`, `defpap`, `pnseclvl` | Допуск точных образцов из `_FIXED` | Проверяется вся группа, включая границы и расположение |
| Шрифты и строки таблиц Word | Контекстный допуск | `test_word_font_switches_are_scoped`, `test_matching_tail_and_late_word_row_properties` |
| `upr/ud`, поля, скрытый текст, ревизии, OLE, изображения, несверяемые объединения | REFUSE | Фиксированный отказ без частичного результата |

Полная поддержка произвольного RTF не заявляется. Файл без customXml в исходном
DOCX также может содержать неподдерживаемые альтернативные представления текста.

## 2026-12-12. Этап 1, независимая проверка метаданных

Уточнения к историческим отказам. Проверки находятся в
[test_rtf_stage1.py](../back/tests/test_rtf_stage1.py).

| Конструкция | Решение | Доказательство |
|---|---|---|
| `upr/ud` | Допускается проверенная пара с совпадающей проекцией текста и одинаковым полем | Ранее отклонённый дополнительный экспорт Word прошёл. Расхождение отклонено |
| `userprops` | Извлекаются статические свойства пяти типов. Название и значение заменяются одной меткой | В промежуточном DOCX только метки, в итоговом описание очищено. Исходные байты восстанавливаются по ключу |
| `datastore` | Только пустой блок или строго пустой XML в согласованной форме | Текст, атрибуты, неизвестные имена, ссылки, OLE и повреждённые данные отклонены |
| Поля, макросы, OLE | Отказ до конвертации | Проверки отсутствия частичного файла |
| Объединения, вложенные таблицы, исправления, скрытый текст, OCR | Отложены | Добавлены структуры данных и интерфейс, исполнение отключено |

Полная поддержка произвольного RTF не заявляется. При отказе рекомендуется
сохранить поддерживаемую копию в DOCX.

## 2026-12-12. Этап 2, сложные таблицы и текстовые слои

Предыдущие строки сохраняют историю пилота. Актуальные условия приведены
в [политике](RTF_POLICY.md), проверки в [test_rtf_stage2.py](../back/tests/test_rtf_stage2.py).

| Конструкция | Текущее решение | Контроль |
|---|---|---|
| `clmgf/clmrg`, `clvmgf/clvmrg` | Допуск при точной сверке | Координаты, размеры объединений и текст. Непустое продолжение отклоняется |
| `itap2`, `nestcell`, `nesttableprops` | Вложенная прямоугольная таблица | Координаты родителя, позиция в тексте и ячейки каждой дочерней строки |
| `v`, `webhidden` | Простые группы и парные переключатели заменяются целиком | Исходного текста нет уже на входе конвертера |
| `revisions`, `revised`, `deleted` | Простые вставки и удаления маскируются | Числовые атрибуты `revauth`, `revdttm` разрешены только внутри поддержанной группы |
| `annotation` | Простая звёздочная группа заменяется меткой | Вложенные инструкции и непроверяемые ссылки запрещены |
| `mstart/mstop`, неоднозначные диапазоны | Отказ | Без частичного результата |
| Картинки | Отложены до этапа 3 | OCR не включён |
| OLE, макросы, поля, бинарные объекты | Постоянный запрет | Ни одна ветка обработки не должна их выполнять |
