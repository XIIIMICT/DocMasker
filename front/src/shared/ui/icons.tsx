import * as Original from "iconoir-react";
import type { ComponentType, SVGProps } from "react";

import { GameIcon, type GameIconName } from "./game-icon";

/** CSS chooses the artwork before paint; both presentations retain the same control. */
function themed(Icon: ComponentType<SVGProps<SVGSVGElement>>, name: GameIconName) {
    return function ThemedIcon(props: SVGProps<SVGSVGElement>) {
        return (
            <>
                <Icon {...props} className={`ordinary-icon ${props.className ?? ""}`} />
                <GameIcon {...props} name={name} />
            </>
        );
    };
}

export const Page = themed(Original.Page, "word");
export const Scan = themed(Original.Page, "pdf");
export const PageEdit = themed(Original.PageEdit, "edit");
export const Table2Columns = themed(Original.Table2Columns, "excel");
export const CloudUpload = themed(Original.CloudUpload, "upload");
export const Download = themed(Original.Download, "download");
export const Key = themed(Original.Key, "key");
export const Archive = themed(Original.Archive, "archive");
export const Search = themed(Original.Search, "search");
export const EditPencil = themed(Original.EditPencil, "edit");
export const Book = themed(Original.Book, "book");
export const StatsReport = themed(Original.StatsReport, "stats");
export const Clock = themed(Original.Clock, "clock");
export const ArrowLeft = themed(Original.ArrowLeft, "back");
export const NavArrowDown = themed(Original.NavArrowDown, "down");
export const Plus = themed(Original.Plus, "plus");
export const CheckCircle = themed(Original.CheckCircle, "check");
export const InfoCircle = themed(Original.InfoCircle, "info");
export const Settings = themed(Original.Settings, "settings");
export const SettingsProfiles = themed(Original.SettingsProfiles, "settings");
export const Brain = themed(Original.Brain, "brain");
export const Community = themed(Original.Community, "community");
export const Globe = themed(Original.Globe, "globe");
export const Computer = themed(Original.Computer, "computer");
export const HalfMoon = themed(Original.HalfMoon, "moon");
export const SunLight = themed(Original.SunLight, "sun");
export const HeadsetHelp = themed(Original.HeadsetHelp, "headset");
export const MailOut = themed(Original.MailOut, "mail");
export const Mail = themed(Original.Mail, "mail");
export const Printer = themed(Original.Printer, "printer");
export const Building = themed(Original.Building, "building");
export const User = themed(Original.User, "user");
export const MapPin = themed(Original.MapPin, "pin");
export const CreditCard = themed(Original.CreditCard, "card");
export const Coins = themed(Original.Coins, "coins");
export const Phone = themed(Original.Phone, "phone");
export const Link = themed(Original.Link, "link");
