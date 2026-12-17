#!/bin/sh
#
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0
#
# Prints the CHANGES.md entry for one version: its "### Version X.Y.Z" heading
# and every line after it, up to the next "### " heading. The heading must name
# this version exactly, as text: nothing follows it but blanks, or blanks and a
# "-" (as in "### Version 1.0.1 - 2026-11-05"), so 1.0.1 selects neither
# 1.0.10's entry nor "### Version 1.0.1-beta". The first such heading wins.
# These lines are the GitHub Release notes (.github/workflows/publish.yml, job
# tag-and-release).
#
# Usage: scripts/changes-entry.sh VERSION FILE
# Exits 0 with the entry printed, 1 (printing nothing) when FILE has no entry
# for VERSION, and 2 on wrong arguments or when FILE is not a readable regular
# file.

set -eu

if [ "$#" -ne 2 ] || [ -z "$1" ] || [ -z "$2" ]; then
    echo "Usage: scripts/changes-entry.sh VERSION FILE" >&2
    exit 2
fi
if [ ! -f "$2" ] || [ ! -r "$2" ]; then
    echo "changes-entry: '$2' is not a readable file" >&2
    exit 2
fi

# The heading reaches awk through the environment and FILE through standard
# input: awk would expand backslash escapes in a -v value, and take a FILE
# operand such as "a=b.md" for a variable assignment.
CHANGES_ENTRY_HEAD="### Version $1" awk '
    BEGIN { head = ENVIRON["CHANGES_ENTRY_HEAD"] }
    index($0, "### ") == 1 {
        if (found) exit
        if (index($0, head) == 1) {
            rest = substr($0, length(head) + 1)
            if (rest ~ /^([ \t]*$|[ \t]+-)/) found = 1
        }
    }
    found { print }
    END { exit found ? 0 : 1 }
' < "$2"
