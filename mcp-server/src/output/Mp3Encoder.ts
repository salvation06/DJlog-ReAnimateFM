export interface Mp3Encoder {
  encode(inputWavBuffer: Buffer, outputPath: string): Promise<void>;
}
