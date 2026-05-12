export interface Range {
  start: number;
  end: number;
}

export function parseRange(header: string, size: number): Range[] {
  const index = header.indexOf('=');

  if (index === -1) {
    throw new Error('invalid range');
  }

  const arr = header.substring(index + 1).split(',');
  const ranges: Range[] = [];

  for (const value of arr) {
    const r = value.split('-');
    let start = parseInt(r[0], 10);
    let end = parseInt(r[1], 10);

    const startIsNaN = isNaN(start);
    const endIsNaN = isNaN(end);

    if (startIsNaN && endIsNaN) {
      continue;
    }

    // -nnn and nnn-
    if (startIsNaN) {
      start = size - end;
      end = size - 1;
    } else if (endIsNaN) {
      end = size - 1;
    }

    if (end >= size) {
      end = size - 1;
    }

    if (start > end || start < 0) {
      continue;
    }

    ranges.push({ start, end });
  }

  if (ranges.length === 0) {
    throw new Error('invalid range: failed to overlap');
  }

  return ranges;
}
