package com.example;

import java.util.Objects;

public class App {

    private int unused;

    public int run(Integer value) {
        Objects.requireNonNull(value);
        if (value > 100) return 100;
        return value;
    }
}
