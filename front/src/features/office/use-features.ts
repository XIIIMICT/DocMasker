"use client";

import { useEffect, useState } from "react";

import { officeRequest, type OfficeFeatures } from "./api";
export function useOfficeFeatures() {
    const [features, setFeatures] = useState<OfficeFeatures & { loading: boolean }>({
        loading: true,
        confirmation: false,
        original_recovery: false,
        batch: false,
        rtf: false,
        xlsm: false,
    });
    useEffect(() => {
        let cancelled = false;
        void officeRequest<OfficeFeatures>("features")
            .then((value) => {
                if (!cancelled && typeof value.confirmation === "boolean")
                    setFeatures({ ...value, loading: false });
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled)
                    setFeatures((current) =>
                        current.loading ? { ...current, loading: false } : current,
                    );
            });
        return () => {
            cancelled = true;
        };
    }, []);
    return features;
}
