"use client";

import { Avatar, Button } from "@heroui/react";
import { useState } from "react";

import { ACCEPTED_EXTENSIONS } from "@/features/masking/types";
import { useMaskerWorkflow } from "@/features/masking/use-masker-workflow";
import { ProfileModal } from "@/features/profile/profile-modal";
import { useApplyProfileTheme } from "@/shared/hooks/use-apply-profile-theme";
import type { ThemePreference } from "@/shared/theme-preference";
import { Brand } from "@/shared/ui/brand";
import { DemaskInputPane, MaskInputPane } from "@/shared/ui/input-panes";
import { MaskResultPane, UnmaskResultPane } from "@/shared/ui/result-panes";
import { SupportButton } from "@/shared/ui/support-button";

export function MaskerPage({
    supportMail,
    userName = "",
    userEmail = "",
    userTheme = "system",
}: {
    supportMail: string;
    userName?: string;
    userEmail?: string;
    userTheme?: ThemePreference;
}) {
    const w = useMaskerWorkflow();
    const [isProfileOpen, setProfileOpen] = useState(false);
    const [profileTheme, setProfileTheme] = useState<ThemePreference>(userTheme);
    useApplyProfileTheme(profileTheme);

    const displayName = userName.trim() || userEmail;
    const nameInitials = userName
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part.slice(0, 1))
        .join("")
        .toUpperCase();
    const initials = nameInitials || userEmail.slice(0, 1).toUpperCase() || "?";

    return (
        <div className="app-shell">
            <header className="app-header">
                <Brand mode={w.mode} onModeChange={w.onModeChange} />
                <div className="app-header__end">
                    <Button
                        className="profile-pill"
                        variant="ghost"
                        onPress={() => setProfileOpen(true)}
                    >
                        <Avatar className="profile-pill__avatar">
                            <Avatar.Fallback>{initials}</Avatar.Fallback>
                        </Avatar>
                        <span className="profile-pill__copy">
                            <strong>{displayName}</strong>
                            <small>{userEmail}</small>
                        </span>
                    </Button>
                    <SupportButton supportMail={supportMail} variant="tertiary" />
                </div>
            </header>

            <ProfileModal
                email={userEmail}
                isOpen={isProfileOpen}
                name={userName}
                onOpenChange={setProfileOpen}
                onThemeSaved={setProfileTheme}
                theme={profileTheme}
            />

            <main className="masker-body">
                <div className="editor-grid">
                    {w.inMaskMode ? (
                        <MaskInputPane
                            input={w.input}
                            inputTextRef={w.inputTextRef}
                            sourceDocRef={w.sourceDocRef}
                            selectedFile={w.selectedFile}
                            inFileMode={w.inFileMode}
                            busy={w.busy}
                            maskEnabled={w.maskEnabled}
                            activeJob={w.activeJob !== null}
                            drag={w.drag}
                            onTextChange={w.onTextChange}
                            onFileActionPress={w.onMaskFileActionPress}
                            onMask={w.handleMask}
                        />
                    ) : (
                        <DemaskInputPane
                            input={w.input}
                            inputTextRef={w.inputTextRef}
                            sourceDocRef={w.sourceDocRef}
                            selectedFile={w.selectedFile}
                            inFileMode={w.inFileMode}
                            busy={w.busy}
                            unmaskEnabled={w.unmaskEnabled}
                            activeJob={w.activeJob !== null}
                            keysInvalid={w.keysInvalid}
                            demaskKeys={w.demaskKeys}
                            inputTab={w.inputTab}
                            demaskStats={w.demaskStats}
                            drag={w.drag}
                            onTextChange={w.onTextChange}
                            onDemaskKeysChange={(value) => w.update({ demaskKeys: value })}
                            onKeysDrop={w.onKeysDrop}
                            onInputTabChange={(key) => w.update({ inputTab: key })}
                            onDataFilePress={w.onDataFileActionPress}
                            onKeysFilePress={w.onKeysFileActionPress}
                            onUnmask={w.handleUnmask}
                        />
                    )}

                    <div className="editor-pane">
                        {w.inMaskMode ? (
                            <MaskResultPane
                                error={w.error}
                                resultTab={w.resultTab}
                                onResultTabChange={(key) => w.update({ resultTab: key })}
                                stats={w.stats}
                                keys={w.keys}
                                maskedNothing={w.maskedNothing}
                                showResultPreview={w.showResultPreview}
                                maskedFile={w.maskedFile}
                                inFileMode={w.inFileMode}
                                result={w.result}
                                resultTextRef={w.resultTextRef}
                                maskedDocRef={w.maskedDocRef}
                                canDownloadResult={w.canDownloadResult}
                                canDownloadKeys={w.canDownloadKeys}
                                onDownloadResult={w.downloadResult}
                                onDownloadKeys={w.downloadKeys}
                            />
                        ) : (
                            <UnmaskResultPane
                                error={w.error}
                                restored={w.restored}
                                restoredFile={w.restoredFile}
                                restoredDocRef={w.restoredDocRef}
                                parsedDemaskKeys={w.parsedDemaskKeys}
                                inFileMode={w.inFileMode}
                                canDownload={w.canDownloadRestored}
                                onDownload={w.downloadRestored}
                            />
                        )}
                    </div>
                </div>

                <input
                    ref={w.fileInputRef}
                    type="file"
                    accept={ACCEPTED_EXTENSIONS.join(",")}
                    hidden
                    onChange={w.onFileSelected}
                />
                <input
                    ref={w.keysInputRef}
                    type="file"
                    accept=".yaml,.yml"
                    hidden
                    onChange={w.onKeysSelected}
                />
            </main>
        </div>
    );
}
