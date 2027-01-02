// The picker intentionally anonymizes filenames. Expo SDK 57's fetch accepts
// expo-file-system File objects via bytes(), rather than legacy URI parts.
export const MAX_PRESCRIPTION_BYTES = 10 * 1024 * 1024;
export const PRESCRIPTION_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type PrescriptionMimeType = typeof PRESCRIPTION_MIME_TYPES[number];
export type MultipartPrescriptionAsset = { uri: string; name: string; mimeType: PrescriptionMimeType; webFile?: File };

export class PrescriptionPickerError extends Error {}

type NativeFileConstructor = typeof import('expo-file-system').File;

function validateFile(file: Pick<Blob, 'size' | 'type'>, mimeType: PrescriptionMimeType) {
    if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new PrescriptionPickerError('أعيدي اختيار صورة الوصفة');
    if (file.size > MAX_PRESCRIPTION_BYTES) throw new PrescriptionPickerError('حجم الصورة الأقصى 10 ميغابايت');
    if (file.type !== mimeType) throw new PrescriptionPickerError('اختاري صورة بصيغة JPG أو PNG أو WebP');
}

export function prescriptionMultipart(asset: MultipartPrescriptionAsset, NativeFile?: NativeFileConstructor): FormData {
    const extension = asset.mimeType === 'image/jpeg' ? 'jpg' : asset.mimeType.slice(6);
    if (!PRESCRIPTION_MIME_TYPES.includes(asset.mimeType) || asset.name !== `prescription.${extension}`) {
        throw new PrescriptionPickerError('أعيدي اختيار صورة الوصفة');
    }
    const body = new FormData();
    if (!NativeFile) {
        if (!asset.webFile) throw new PrescriptionPickerError('أعيدي اختيار صورة الوصفة');
        validateFile(asset.webFile, asset.mimeType);
        body.append('file', asset.webFile, asset.name);
    } else {
        // Expo File implements Blob but does not inherit global Blob. Its SDK
        // FormData patch therefore ignores append's optional filename for File.
        // Override the name on the actual filesystem File, not the disk path.
        class NamedPrescriptionFile extends NativeFile {
            override get name() { return asset.name; }
        }
        const file = new NamedPrescriptionFile(asset.uri);
        if (!file.exists || file.name !== asset.name) throw new PrescriptionPickerError('أعيدي اختيار صورة الوصفة');
        validateFile(file, asset.mimeType);
        body.append('file', file);
    }
    return body;
}
