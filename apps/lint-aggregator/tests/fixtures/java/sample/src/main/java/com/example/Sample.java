package com.example;

import java.util.*;
import java.io.File;

public class Sample {

    private int unusedField;

    public int classify(int a, int b, int c, boolean d) {
        int result = 0;
        if (a > 1) {
            if (b > 2) {
                if (c > 3) {
                    if (d) {
                        result = 42;
                    }
                }
            }
        }
        switch (a) {
            case 1:
                result += 7;
                break;
            case 2:
                result += 9;
                break;
        }
        return result;
    }

    public void swallow() {
        try {
            Integer.parseInt("12");
        } catch (NumberFormatException e) {
        }
    }

    public boolean same(String s) {
        return s == "x";
    }

    @Override
    public boolean equals(Object o) {
        return o instanceof Sample;
    }

    public void shout() {
        System.out.println("hello");
    }

    public List<String> names() {
        return new ArrayList<>();
    }
}
