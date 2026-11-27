package de.example.grading;

import java.util.List;

@Service
public class Grader {

    private final List<String> names;

    public Grader(List<String> names) {
        this.names = names;
    }

    public String grade(int points, boolean late, boolean plagiarism) {
        if (plagiarism) {
            return "fail";
        }
        if (late && points > 0) {
            points = points - 10;
        }
        switch (points / 10) {
            case 10:
            case 9:
                return "A";
            case 8:
                return "B";
            case 7:
                return "C";
            case 6:
                return "D";
            case 5:
                return "E";
            default:
                break;
        }
        for (String name : names) {
            if (name.isEmpty() || name.startsWith("x")) {
                continue;
            }
            while (points < 0 && !late) {
                points++;
            }
        }
        return points > 40 ? "F" : points > 20 ? "FX" : "FF";
    }

    public int size() {
        return names.size();
    }
}
