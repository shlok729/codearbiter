// What the editor holds before anything has been written. Each one compiles and
// prints nothing.
import type { Language } from '@codearbiter/shared';

export const TEMPLATES: Record<Language, string> = {
  CPP20: `// C++20
#include <iostream>

using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);

    // Read from standard input, print to standard output.

    return 0;
}
`,
  JAVA: `// Java 25. The class must be named Main.
import java.io.*;
import java.util.*;

public class Main {
    public static void main(String[] args) throws IOException {
        var in = new BufferedReader(new InputStreamReader(System.in));

        // Read from standard input, print to standard output.

    }
}
`,
  PYTHON: `# Python 3.13
import sys


def main():
    data = sys.stdin.read().split()

    # Read from standard input, print to standard output.


main()
`,
};
