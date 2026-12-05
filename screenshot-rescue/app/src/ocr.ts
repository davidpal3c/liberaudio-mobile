/**
 * The ML Kit seam: recogniser output in, core's normalised lines out.
 *
 * Two jobs and nothing else. It normalises the native frame rectangles into the
 * resolution-independent `OcrLine` the layout pass expects, and it hands them to
 * `extractCandidate` — the recognition decision stays in core, where it is tested
 * without a device.
 *
 * ML Kit reports pixel rectangles relative to the decoded bitmap, so the image's own
 * dimensions are the denominator, and it measures y downwards from the top while core
 * measures it upwards from the bottom. It reports no confidence, so none is invented
 * here.
 */

import { recognizeText, type Text } from "@infinitered/react-native-mlkit-text-recognition";
import { Image } from "react-native";
import { File, Paths } from "expo-file-system";
import { extractCandidate, type LayoutResult, type OcrLine } from "screenshot-rescue-core";

/** Where the probe expects the reference screenshots to have been copied. */
export const FIXTURE_DIR = "shazam";

export interface ProbePage {
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly lines: readonly OcrLine[];
  readonly result: LayoutResult;
}

function imageSize(uri: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    Image.getSize(
      uri,
      (width, height) => resolve({ width, height }),
      (error) => reject(error instanceof Error ? error : new Error(String(error))),
    );
  });
}

/** Normalise one recogniser result against the image it came from. */
export function toLines(text: Text, width: number, height: number): OcrLine[] {
  return text.blocks
    .flatMap((block) => block.lines)
    .filter((line) => line.text.trim().length > 0)
    .map((line) => ({
      text: line.text,
      // ML Kit measures y from the image's top edge and core's `top` grows upwards
      // from the bottom, so the frame's top edge is the one to flip. Getting this
      // backwards does not look like a coordinate bug: the text still reads correctly
      // and only the layout pass quietly refuses every page.
      top: 1 - line.frame.top / height,
      height: (line.frame.bottom - line.frame.top) / height,
      left: line.frame.left / width,
    }));
}

export function fixtureUri(file: string): string {
  return new File(Paths.document, FIXTURE_DIR, file).uri;
}

/** Recognise one screenshot and run it through the profile's layout pass. */
export async function readPage(file: string): Promise<ProbePage> {
  const uri = fixtureUri(file);
  const [size, recognised] = await Promise.all([imageSize(uri), recognizeText(uri)]);
  const lines = toLines(recognised, size.width, size.height);
  return { file, width: size.width, height: size.height, lines, result: extractCandidate(lines) };
}
