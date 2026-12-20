export {};

declare global {
  interface Window {
    ImageClipboard: {
      filesFrom(data: DataTransfer | null): File[];
      read(): Promise<{ images: File[]; text: string }>;
      copy(blobOrUrl: Blob | string): Promise<void>;
    };
  }
}
